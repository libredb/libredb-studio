/**
 * Every member of `WorkspaceFeatures` (src/workspace/types.ts) that the embedded workspace does not read carries
 * `@deprecated` in its doc comment, and every member it reads does not (#3666).
 *
 * The interface is published in `@libredb/studio` and set by hosts outside this repository, so a member that is
 * declared but never read is a promise the type makes and the workspace does not keep. The doc comment is where a host
 * reads that, and this test holds the two in step: a member that stops being read must be marked until the next major
 * removes it, and a marked member that becomes real must lose its mark.
 *
 * A read is found in the syntax trees of every `.ts` and `.tsx` file under src/workspace/, never in their text, so a
 * comment or a string that names a member is not one. A features value is `DEFAULT_WORKSPACE_FEATURES`, a name bound
 * by a `features` key of a binding pattern (the prop `StudioWorkspace` and `useQueryAdapter` take), a variable whose
 * initializer spreads one of those (the merged object) and a variable initialized with one of those names. A read of
 * one is a `.member` or `["member"]` access on it, or a key of an object binding pattern destructuring it, in a
 * declaration or under the `features` key itself. Passing the value on or `void`-ing it reads no member.
 *
 * The two sides read the mark differently. A member that is not read must carry a `@deprecated` that starts a line of
 * its last doc comment, the one place the mark is written, and ends where TypeScript's scanner ends a tag name (a
 * space, a tab, a line end, `*` or `}`), so `@deprecated:` or `@deprecated-since` is not the mark: TypeScript 7.1.2
 * reports neither. A member that is read is refused when any doc comment before it holds `@deprecated` anywhere:
 * TypeScript 7.1.2 reports a member deprecated for a tag mid-sentence or in an earlier doc comment too, and strikes it
 * through for every host. That side is wider than the compiler (it also refuses `@deprecated` in backticks or in an
 * inline tag, which the compiler skips), so a read member's doc comment does not mention the tag at all.
 *
 * Those tracked reads find the members that are read. A member marked `@deprecated` that is read in a form they do not
 * follow (a plain parameter, a renamed key, a property chain, a cast) would keep its mark, so a second check holds the
 * marked ones by name, on any receiver: in the same files, no property access, static element access or object binding
 * key names a member any doc comment marks `@deprecated`, and outside types.ts no string literal equals one, so a read
 * by a variable key off a value neither check follows (`flags[key]` reached with `"charts"`) is refused at the string.
 * A string that another module owns and that happens to equal such a name (a `BottomPanelMode` id such as `"charts"`)
 * is imported from that module as a named constant it exports, so the workspace holds no literal of it.
 * The member's declaration in the interface and its key in `DEFAULT_WORKSPACE_FEATURES` are neither, so they are not
 * counted. A features value handed to a module outside src/workspace/ is not followed: a read there is found by neither
 * check.
 */
import { beforeAll, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as ts from "typescript/ast";
import { platformTimeoutMs } from "../helpers/platform-timeout";
import { withSyntaxParser } from "../../scripts/typescript-syntax.mjs";

const ROOT = join(import.meta.dir, "..", "..");
const WORKSPACE = "src/workspace";
const TYPES = `${WORKSPACE}/types.ts`;
const DEFAULTS = "DEFAULT_WORKSPACE_FEATURES";

/**
 * A file that reads members in each form the tracked scan accepts, and names one only in forms it does not, parsed
 * beside the real files so the scan is shown to find each form the real files may not use today.
 */
const PLANTED_PATH = `${WORKSPACE}/planted-features-reads.tsx`;
const PLANTED_TEXT = `
import { DEFAULT_WORKSPACE_FEATURES } from "./types";
export function Planted({ features: featuresProp, other }: Props) {
  const features = { ...DEFAULT_WORKSPACE_FEATURES, ...featuresProp };
  const alias = features;
  const { charts } = features;
  const transactions = featuresProp?.transactions;
  const masked = alias["dataMasking"];
  const diagram = features!.schemaDiagram;
  const generator = (features).testDataGenerator;
  const elsewhere = other.connectionManagement; // features.dataImport in a comment
  return [charts, transactions, masked, diagram, generator, elsewhere, "features.dataImport"];
}
export function Nested({ features: { inlineEditing } }: Props) {
  return inlineEditing && DEFAULT_WORKSPACE_FEATURES.codeGenerator;
}
`;
const PLANTED_READS = [
  "charts",
  "codeGenerator",
  "dataMasking",
  "inlineEditing",
  "schemaDiagram",
  "testDataGenerator",
  "transactions",
];

/** A file that reads a features value by a key the scan cannot name, which it refuses rather than skips. */
const COMPUTED_PATH = `${WORKSPACE}/planted-computed-read.ts`;
const COMPUTED_TEXT = `
import { DEFAULT_WORKSPACE_FEATURES } from "./types";
const key = "charts";
export const offered = DEFAULT_WORKSPACE_FEATURES[key];
`;

/**
 * An interface in the shape of `WorkspaceFeatures`, one member for each place a `@deprecated` stands in these cases, and
 * how the member reader is to take each: as the mark a member that is not read must carry, and as a tag the compiler
 * reports, which a member that is read must not carry.
 */
const PLANTED_INTERFACE_PATH = `${WORKSPACE}/planted-interface.ts`;
const PLANTED_INTERFACE_TEXT = `
export interface WorkspaceFeatures {
  /** @deprecated Starts the comment. */
  starts?: boolean;
  /**
   * Text first.
   * @deprecated Starts a later line.
   */
  laterLine?: boolean;
  /** Names @deprecated mid-sentence, which the guard does not take as the mark. */
  midSentence?: boolean;
  /** @deprecated In an earlier doc comment, which the guard does not take as the mark. */
  /** The member's own doc comment. */
  earlierComment?: boolean;
  /** @deprecated In the doc comment, with a line comment after it. */
  // A line comment is no doc comment.
  lineCommentAfter?: boolean;
  /** @deprecated*/
  endOfComment?: boolean;
  /** @deprecated: after a colon, which TypeScript does not take as the tag. */
  colon?: boolean;
  /** @deprecated. after a full stop, which TypeScript does not take as the tag. */
  fullStop?: boolean;
  /** @deprecated-since-2.6, which TypeScript does not take as the tag. */
  hyphen?: boolean;
  /** @deprecated$ after a dollar sign, which TypeScript does not take as the tag. */
  dollar?: boolean;
  /** @deprecated\u00a0after a no-break space, which TypeScript does not take as the tag. */
  noBreakSpace?: boolean;
  bare?: boolean;
}
`;
/** The line of the planted interface that declares `name`. */
const plantedLine = (name: string): number =>
  PLANTED_INTERFACE_TEXT.split("\n").findIndex((line) => line.trimStart().startsWith(`${name}?:`)) + 1;
/** A planted member and how the member reader is to take it. */
const plantedMember = (name: string, deprecated: boolean, tagged: boolean) => ({
  name,
  line: plantedLine(name),
  deprecated,
  tagged,
});
const PLANTED_MEMBERS = [
  plantedMember("starts", true, true),
  plantedMember("laterLine", true, true),
  plantedMember("midSentence", false, true),
  plantedMember("earlierComment", false, true),
  plantedMember("lineCommentAfter", true, true),
  plantedMember("endOfComment", true, true),
  plantedMember("colon", false, true),
  plantedMember("fullStop", false, true),
  plantedMember("hyphen", false, true),
  plantedMember("dollar", false, true),
  plantedMember("noBreakSpace", false, true),
  plantedMember("bare", false, false),
];
/** The planted members that carry the tag somewhere but not the mark. */
const PLANTED_TAGGED_UNMARKED = PLANTED_MEMBERS.filter((member) => member.tagged && !member.deprecated).map(
  (member) => member.name,
);

/**
 * The deprecated members the planted forms below read, fixed here so that the planted case does not change when a
 * real member gains or loses its mark.
 */
const PLANTED_DEPRECATED = new Set(["charts", "connectionManagement", "dataMasking", "inlineEditing", "transactions"]);

/**
 * One line each: a read of a deprecated member in a form the tracked scan does not follow, and the member it reads; a
 * line with no member names one only where the receiver-agnostic check is not to count it.
 */
const PLANTED_FORMS: readonly { readonly code: string; readonly member?: string }[] = [
  { code: `import { DEFAULT_WORKSPACE_FEATURES, type WorkspaceFeatures } from "./types";` },
  // Off the props, through an optional chain.
  { code: `export const f1 = (props: Props) => props.features?.charts;`, member: "charts" },
  // A plain parameter, which is no binding element.
  { code: `export function f2(features: Required<WorkspaceFeatures>) { return features.charts; }`, member: "charts" },
  // A parameter of another name.
  { code: `export const f3 = (flags: { dataMasking: boolean }) => flags.dataMasking;`, member: "dataMasking" },
  // Destructuring a call's result.
  {
    code: `export const f4 = (p: WorkspaceFeatures) => { const { transactions } = useMemo(() => ({ ...DEFAULT_WORKSPACE_FEATURES, ...p }), [p]); return transactions; };`,
    member: "transactions",
  },
  // The features value under a renamed key.
  {
    code: `export const f6 = ({ flags }: { flags: Required<WorkspaceFeatures> }) => flags.transactions;`,
    member: "transactions",
  },
  // A property chain.
  {
    code: `export const f7 = (whole: { features: WorkspaceFeatures }) => whole.features.inlineEditing;`,
    member: "inlineEditing",
  },
  // A cast.
  {
    code: `export const f8 = (features: WorkspaceFeatures) => (features as Required<WorkspaceFeatures>).charts;`,
    member: "charts",
  },
  // A variable initialized with a property of the props.
  {
    code: `export function f9(props: Props) { const f = props.features; return f?.connectionManagement; }`,
    member: "connectionManagement",
  },
  // A static element access, and a binding key renamed to another local.
  { code: `export const byString = (flags: WorkspaceFeatures) => flags["dataMasking"];`, member: "dataMasking" },
  {
    code: `export const renamed = ({ inlineEditing: editing }: WorkspaceFeatures) => editing;`,
    member: "inlineEditing",
  },
  // A variable key off a value neither scan follows, reached only through the string that names the member.
  { code: `export const enabled = (flags: WorkspaceFeatures, key: keyof WorkspaceFeatures) => flags[key];` },
  { code: `export const offered = (flags: WorkspaceFeatures) => enabled(flags, "charts");`, member: "charts" },
  // A member that is not deprecated, in an access and in a string, and the names in a comment, a variable and a
  // computed key, a declaration and an object literal's key.
  {
    code: `export const kept = (features: WorkspaceFeatures) => [features.codeGenerator, "codeGenerator", features[charts]]; // .charts`,
  },
  { code: `export interface Declared { transactions?: boolean }` },
  { code: `export const keyed = { dataMasking: false };` },
  // A string another module owns that equals a deprecated member's name, imported from it as a named constant.
  { code: `import { CHARTS_MODE, type BottomPanelMode } from "@/components/studio/BottomPanel";` },
  { code: `export const charting = (mode: BottomPanelMode) => mode === CHARTS_MODE;` },
];
const PLANTED_FORMS_PATH = `${WORKSPACE}/planted-deprecated-reads.tsx`;
const PLANTED_FORMS_TEXT = PLANTED_FORMS.map((form) => form.code).join("\n");
const PLANTED_FORMS_USES = PLANTED_FORMS.flatMap((form, index) =>
  form.member === undefined ? [] : [`${PLANTED_FORMS_PATH}:${index + 1}: ${form.member}`],
);
/** The line of the planted forms that names a deprecated member only in a string, which types.ts may hold. */
const PLANTED_STRING_USE = `${PLANTED_FORMS_PATH}:${PLANTED_FORMS.findIndex((form) => form.code.includes(`"charts"`)) + 1}: charts`;

/** A member of `WorkspaceFeatures`, the line that declares it and the two readings of its leading doc comments. */
interface Member {
  readonly name: string;
  readonly line: number;
  /** A `@deprecated` starts a line of its last doc comment: the mark a member that is not read must carry. */
  readonly deprecated: boolean;
  /**
   * Any doc comment before it holds `@deprecated` anywhere, which covers each place TypeScript 7.1.2 was measured to
   * report it (mid-sentence, an earlier doc comment) and some it skips (backticks, an inline tag).
   */
  readonly tagged: boolean;
}

interface Scan {
  readonly members: readonly Member[];
  /** The member names the real files under src/workspace/ read off a features value. */
  readonly reads: ReadonlySet<string>;
  /** Each name of a deprecated member in a read in the real files, on any receiver, as `path:line: member`. */
  readonly deprecatedUses: readonly string[];
  /** The planted files, parsed by the same parser. */
  readonly planted: ts.SourceFile;
  readonly computed: ts.SourceFile;
  readonly plantedInterface: ts.SourceFile;
  readonly plantedForms: ts.SourceFile;
}

/** The text of an element access argument when it is a string literal: an identifier there is a variable. */
function literalKey(node: ts.Node): string | undefined {
  return ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) ? node.text : undefined;
}

/** The text of a property name when it is an identifier or a string literal. */
function staticName(node: ts.Node | undefined): string | undefined {
  if (node === undefined) return undefined;
  return ts.isIdentifier(node) ? node.text : literalKey(node);
}

/** The members of `WorkspaceFeatures` in `tree`, whose text is `text`, with both readings of their doc comments. */
function workspaceFeatureMembers(tree: ts.SourceFile, text: string): Member[] {
  const members: Member[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isInterfaceDeclaration(node) && node.name.text === "WorkspaceFeatures") {
      for (const member of node.members) {
        if (!ts.isPropertySignatureDeclaration(member))
          throw new Error(`WorkspaceFeatures has a member that is not a property`);
        const name = staticName(member.name);
        if (name === undefined) throw new Error("WorkspaceFeatures has a member with a computed name");
        const docs = (ts.getLeadingCommentRanges(text, member.pos) ?? [])
          .map((range) => text.slice(range.pos, range.end))
          .filter((comment) => comment.startsWith("/**"));
        const doc = docs.at(-1) ?? "";
        members.push({
          name,
          line: tree.getLineAndCharacterOfPosition(member.name.getStart(tree)).line + 1,
          // The tag name ends at TypeScript's jsDocTagTerminators: a space, a tab, a line end, `*` or `}`.
          deprecated: /^\s*\*?\s*@deprecated(?=[ \t\n\r*}])/m.test(doc.replace(/^\/\*\*/, "")),
          tagged: docs.some((comment) => /@deprecated\b/.test(comment)),
        });
      }
      return;
    }
    node.forEachChild(visit);
  };
  visit(tree);
  return members;
}

/** Whether `node` spreads one of `names` into an object literal somewhere inside it. */
function spreadsOneOf(node: ts.Node, names: ReadonlySet<string>): boolean {
  if (ts.isSpreadAssignment(node) && ts.isIdentifier(node.expression) && names.has(node.expression.text)) return true;
  return node.forEachChild((child) => (spreadsOneOf(child, names) ? true : undefined)) === true;
}

/** The member names `pattern` destructures, by key or by shorthand name; a rest element names none. */
function bindingKeys(pattern: ts.ObjectBindingPattern): string[] {
  return pattern.elements.flatMap((element) => {
    if (element.dotDotDotToken !== undefined) return [];
    const key = staticName(element.propertyName ?? element.name);
    return key === undefined ? [] : [key];
  });
}

/** The member names the file `tree` reads off a features value, as the file docblock defines both. */
function featureReads(tree: ts.SourceFile): Set<string> {
  const values = new Set<string>([DEFAULTS]);
  const reads = new Set<string>();
  const isValue = (node: ts.Node): boolean => {
    const inner = ts.isNonNullExpression(node) || ts.isParenthesizedExpression(node) ? node.expression : node;
    return ts.isIdentifier(inner) && values.has(inner.text);
  };
  // Bindings first, in source order, so an alias of a value declared before it is a value too.
  const bind = (node: ts.Node): void => {
    if (
      ts.isBindingElement(node) &&
      node.name !== undefined &&
      staticName(node.propertyName ?? node.name) === "features"
    ) {
      if (ts.isIdentifier(node.name)) values.add(node.name.text);
      else if (ts.isObjectBindingPattern(node.name)) for (const key of bindingKeys(node.name)) reads.add(key);
    } else if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer !== undefined &&
      (isValue(node.initializer) || spreadsOneOf(node.initializer, values))
    ) {
      values.add(node.name.text);
    }
    node.forEachChild(bind);
  };
  bind(tree);
  const read = (node: ts.Node): void => {
    if (ts.isPropertyAccessExpression(node) && isValue(node.expression)) {
      reads.add(node.name.text);
    } else if (ts.isElementAccessExpression(node) && isValue(node.expression)) {
      const key = literalKey(node.argumentExpression);
      if (key === undefined) throw new Error(`${tree.fileName} reads a features value by a computed key`);
      reads.add(key);
    } else if (
      ts.isVariableDeclaration(node) &&
      ts.isObjectBindingPattern(node.name) &&
      node.initializer !== undefined &&
      isValue(node.initializer)
    ) {
      for (const key of bindingKeys(node.name)) reads.add(key);
    }
    node.forEachChild(read);
  };
  read(tree);
  return reads;
}

/**
 * Each name in `deprecated` that the file `tree`, at `path`, reads on any receiver: the name of a property access, the
 * static argument of an element access or the key of an object binding pattern, and in a file other than types.ts any
 * other string literal, as `path:line: member`.
 */
function deprecatedUses(tree: ts.SourceFile, path: string, deprecated: ReadonlySet<string>): string[] {
  const uses: string[] = [];
  const visit = (node: ts.Node): void => {
    let key: ts.Node | undefined;
    let name: string | undefined;
    if (ts.isPropertyAccessExpression(node)) {
      key = node.name;
      name = node.name.text;
    } else if (ts.isElementAccessExpression(node)) {
      key = node.argumentExpression;
      name = literalKey(key);
    } else if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
      key = node.propertyName ?? node.name;
      name = staticName(key);
    } else if (path !== TYPES && literalKey(node) !== undefined && !isCountedKey(node)) {
      key = node;
      name = literalKey(node);
    }
    if (key !== undefined && name !== undefined && deprecated.has(name)) {
      uses.push(`${path}:${tree.getLineAndCharacterOfPosition(key.getStart(tree)).line + 1}: ${name}`);
    }
    node.forEachChild(visit);
  };
  visit(tree);
  return uses;
}

/** Whether the string `node` is an element access argument or a binding key, which `deprecatedUses` counts as such. */
function isCountedKey(node: ts.Node): boolean {
  const { parent } = node;
  return (
    (ts.isElementAccessExpression(parent) && parent.argumentExpression === node) ||
    (ts.isBindingElement(parent) && parent.propertyName === node && ts.isObjectBindingPattern(parent.parent))
  );
}

/** Every `.ts` and `.tsx` file under src/workspace/, as a path from the repository root. */
function workspaceFiles(): string[] {
  return readdirSync(join(ROOT, WORKSPACE), { recursive: true, encoding: "utf8" })
    .filter((file) => /\.tsx?$/.test(file))
    .map((file) => `${WORKSPACE}/${file.replaceAll("\\", "/")}`)
    .sort();
}

async function scanWorkspace(): Promise<Scan> {
  const files = workspaceFiles().map((path) => ({ path, text: readFileSync(join(ROOT, path), "utf8") }));
  const typesFile = files.find((file) => file.path === TYPES);
  if (typesFile === undefined) throw new Error(`${TYPES} is not under ${WORKSPACE}`);
  const [trees, planted, computed, plantedInterface, plantedForms] = await withSyntaxParser((parser) =>
    Promise.all([
      Promise.all(files.map((file) => parser.parse(file.path, file.text))),
      parser.parse(PLANTED_PATH, PLANTED_TEXT),
      parser.parse(COMPUTED_PATH, COMPUTED_TEXT),
      parser.parse(PLANTED_INTERFACE_PATH, PLANTED_INTERFACE_TEXT),
      parser.parse(PLANTED_FORMS_PATH, PLANTED_FORMS_TEXT),
    ]),
  );
  const members = workspaceFeatureMembers(trees[files.indexOf(typesFile)], typesFile.text);
  const deprecated = new Set(members.filter((member) => member.tagged).map((member) => member.name));
  const reads = new Set<string>();
  for (const tree of trees) for (const name of featureReads(tree)) reads.add(name);
  return {
    members,
    reads,
    deprecatedUses: trees.flatMap((tree, index) => deprecatedUses(tree, files[index].path, deprecated)),
    planted,
    computed,
    plantedInterface,
    plantedForms,
  };
}

// The scan parses the files of src/workspace/ and the planted ones through one `tsc --api` process, once, before the
// tests read its result: the whole file took 0.62 s to 0.69 s as one of four copies of it on one core with coverage.
// 40 s is the bound most other scans that pass platformTimeoutMs set; the one `beforeAll` scan with another bound, in
// tests/unit/db/grpc/seam-guard.test.ts, sets 120 s because it parses every file of the repository. 40 s leaves CI's
// slower runners a wide margin, still reports a hung parser as this hook's one bounded failure rather than as the
// file's kill, and doubled on Windows stays above the 60 s the runner gives every test there.
const BOUND = platformTimeoutMs(40_000);

const UNREAD_UNMARKED =
  "a member of WorkspaceFeatures, listed as path:line: member, is read in no form the tracked scan follows and no " +
  "@deprecated starts a line of its last doc comment: mark it there, or write its read in a form the file docblock " +
  "lists";
const READ_TAGGED =
  "a member of WorkspaceFeatures, listed as path:line: member, is read and a doc comment before it holds @deprecated " +
  "somewhere. TypeScript reports the tag mid-sentence and in an earlier doc comment too, and this check refuses any " +
  "mention of it: drop the tag and its note";
const DEPRECATED_USE =
  "a member a doc comment marks @deprecated is named by a read on some receiver, or by a string outside types.ts. " +
  "The check goes by name: a real read is to be written in a form the tracked scan follows (the file docblock lists " +
  "them), and then its @deprecated and its note dropped; another object's property, or a string the workspace owns, " +
  "takes another name, and a string another module owns is imported from that module as a named constant it exports";

/** Each of `members`, declared in the file at `path`, as `path:line: member`. */
function listed(members: readonly Member[], path: string): string[] {
  return members.map((member) => `${path}:${member.line}: ${member.name}`);
}

/** Each member, declared at `path`, that is not in `reads` and carries no mark, as `path:line: member`. */
function unreadUnmarked(members: readonly Member[], reads: ReadonlySet<string>, path: string): string[] {
  return listed(
    members.filter((member) => !reads.has(member.name) && !member.deprecated),
    path,
  );
}

/** Each member, declared at `path`, in `reads` that any doc comment tags `@deprecated`, as `path:line: member`. */
function readTagged(members: readonly Member[], reads: ReadonlySet<string>, path: string): string[] {
  return listed(
    members.filter((member) => reads.has(member.name) && member.tagged),
    path,
  );
}

/** Fails with `UNREAD_UNMARKED` listing each member `unreadUnmarked` finds. */
function expectUnreadMarked(members: readonly Member[], reads: ReadonlySet<string>, path: string): void {
  expect(unreadUnmarked(members, reads, path), UNREAD_UNMARKED).toEqual([]);
}

/** Fails with `READ_TAGGED` listing each member `readTagged` finds. */
function expectReadUntagged(members: readonly Member[], reads: ReadonlySet<string>, path: string): void {
  expect(readTagged(members, reads, path), READ_TAGGED).toEqual([]);
}

/** Fails with `DEPRECATED_USE` listing `uses`. */
function expectNoDeprecatedUse(uses: readonly string[]): void {
  expect(uses, DEPRECATED_USE).toEqual([]);
}

let scan: Scan;
beforeAll(async () => {
  scan = await scanWorkspace();
}, BOUND);

describe("WorkspaceFeatures members the embedded workspace does not read are deprecated", () => {
  test("the scan finds the reads in each form it accepts, and no name in a comment, a string or another value", () => {
    expect([...featureReads(scan.planted)].sort()).toEqual(PLANTED_READS);
  });

  test("the scan refuses a read of a features value by a computed key", () => {
    expect(() => featureReads(scan.computed)).toThrow("reads a features value by a computed key");
  });

  test("the mark is a @deprecated that starts a line of the last doc comment and ends as TypeScript ends a tag", () => {
    expect(workspaceFeatureMembers(scan.plantedInterface, PLANTED_INTERFACE_TEXT)).toEqual(PLANTED_MEMBERS);
  });

  test("a member that is not read needs the mark, and one that is read is refused for a @deprecated anywhere", () => {
    const members = workspaceFeatureMembers(scan.plantedInterface, PLANTED_INTERFACE_TEXT);
    const at = (name: string) => `${PLANTED_INTERFACE_PATH}:${plantedLine(name)}: ${name}`;
    expect(() => expectUnreadMarked(members, new Set(), PLANTED_INTERFACE_PATH)).toThrow(UNREAD_UNMARKED);
    expect(() =>
      expectUnreadMarked(members, new Set([...PLANTED_TAGGED_UNMARKED, "bare"]), PLANTED_INTERFACE_PATH),
    ).not.toThrow();
    // The unread side reads the mark, not the looser tag: each member tagged only where the mark is not taken fails.
    expect(unreadUnmarked(members, new Set(["bare"]), PLANTED_INTERFACE_PATH)).toEqual(PLANTED_TAGGED_UNMARKED.map(at));
    expect(() => expectReadUntagged(members, new Set(["midSentence"]), PLANTED_INTERFACE_PATH)).toThrow(READ_TAGGED);
    expect(() => expectReadUntagged(members, new Set(["earlierComment"]), PLANTED_INTERFACE_PATH)).toThrow(READ_TAGGED);
    expect(readTagged(members, new Set(["midSentence", "colon", "bare"]), PLANTED_INTERFACE_PATH)).toEqual([
      at("midSentence"),
      at("colon"),
    ]);
    expect(() => expectReadUntagged(members, new Set(["bare"]), PLANTED_INTERFACE_PATH)).not.toThrow();
  });

  test("the interface and the reads are found", () => {
    const { members, reads } = scan;
    // Without members or reads the two tests below pass over nothing.
    expect(members.length, `no member of WorkspaceFeatures found in ${TYPES}`).toBeGreaterThan(0);
    expect(reads.size, `no read of a features value found under ${WORKSPACE}`).toBeGreaterThan(0);
    const names = new Set(members.map((member) => member.name));
    expect(
      [...reads].filter((name) => !names.has(name)),
      "a read names no member of WorkspaceFeatures",
    ).toEqual([]);
  });

  test("every member that is not read carries @deprecated", () => {
    expectUnreadMarked(scan.members, scan.reads, TYPES);
  });

  test("every member that is read carries no @deprecated", () => {
    expectReadUntagged(scan.members, scan.reads, TYPES);
  });

  test("the receiver-agnostic check finds a deprecated member read in each form the tracked scan does not follow", () => {
    expect(deprecatedUses(scan.plantedForms, PLANTED_FORMS_PATH, PLANTED_DEPRECATED)).toEqual(PLANTED_FORMS_USES);
  });

  test("the receiver-agnostic check counts a string that names a deprecated member outside types.ts only", () => {
    const asTypes = (use: string) => use.replace(PLANTED_FORMS_PATH, TYPES);
    expect(deprecatedUses(scan.plantedForms, TYPES, PLANTED_DEPRECATED)).toEqual(
      PLANTED_FORMS_USES.filter((use) => use !== PLANTED_STRING_USE).map(asTypes),
    );
  });

  test("the receiver-agnostic check's failure says a read is to take a tracked form and the check goes by name", () => {
    expect(() => expectNoDeprecatedUse(PLANTED_FORMS_USES)).toThrow(
      /a real read is to be written in a form the tracked/,
    );
    expect(() => expectNoDeprecatedUse(PLANTED_FORMS_USES)).toThrow(/goes by name: .* another object's property/);
    expect(() => expectNoDeprecatedUse(PLANTED_FORMS_USES)).toThrow(
      /a string another module owns is imported from that module as a named constant/,
    );
  });

  test("no file under src/workspace/ reads a deprecated member, on any receiver", () => {
    expectNoDeprecatedUse(scan.deprecatedUses);
  });
});
