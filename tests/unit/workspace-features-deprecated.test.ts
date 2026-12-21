/**
 * Every member of `WorkspaceFeatures` (src/workspace/types.ts) that the embedded workspace does not read carries
 * `@deprecated` in its doc comment, and every member it reads does not (#3666).
 *
 * The interface is published in `@libredb/studio` and set by hosts outside this repository, so a member that is
 * declared but never read is a promise the type makes and the workspace does not keep. The doc comment is where a host
 * reads that, and this test holds the two in step: a member that stops being read must be marked, and a marked member
 * that becomes real must lose its mark (#3702).
 *
 * A read is found in the syntax trees of every `.ts` and `.tsx` file under src/workspace/, never in their text, so a
 * comment or a string that names a member is not one. A features value is `DEFAULT_WORKSPACE_FEATURES`, a name bound
 * by a `features` key of a binding pattern (the prop `StudioWorkspace` and `useQueryAdapter` take), a variable whose
 * initializer spreads one of those (the merged object) and a variable initialized with one of those names. A read of
 * one is a `.member` or `["member"]` access on it, or a key of an object binding pattern destructuring it, in a
 * declaration or under the `features` key itself. Passing the value on or `void`-ing it reads no member.
 */
import { describe, expect, test } from "bun:test";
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
 * A file that reads members in each form the scan accepts, and names one only in forms it does not, parsed beside the
 * real files so the scan is shown to find each form the real files may not use today.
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
  const elsewhere = other.connectionManagement; // features.schemaDiagram in a comment
  return [charts, transactions, masked, elsewhere, "features.dataImport"];
}
export function Nested({ features: { inlineEditing } }: Props) {
  return inlineEditing && DEFAULT_WORKSPACE_FEATURES.codeGenerator;
}
`;
const PLANTED_READS = ["charts", "codeGenerator", "dataMasking", "inlineEditing", "transactions"];

/** A member of `WorkspaceFeatures` and whether its leading doc comment carries `@deprecated`. */
interface Member {
  readonly name: string;
  readonly deprecated: boolean;
}

interface Scan {
  readonly members: readonly Member[];
  /** The member names the real files under src/workspace/ read off a features value. */
  readonly reads: ReadonlySet<string>;
  /** The member names the planted file reads. */
  readonly plantedReads: ReadonlySet<string>;
}

/** The text of a property name or element access argument when it is an identifier or a string literal. */
function staticName(node: ts.Node | undefined): string | undefined {
  if (node === undefined) return undefined;
  if (ts.isIdentifier(node) || ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  return undefined;
}

/** The members of `WorkspaceFeatures` in `tree`, whose text is `text`, with whether each is deprecated. */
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
        members.push({ name, deprecated: /^\s*\*?\s*@deprecated\b/m.test(doc.replace(/^\/\*\*/, "")) });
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
      const key = staticName(node.argumentExpression);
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
  const [trees, planted] = await withSyntaxParser((parser) =>
    Promise.all([
      Promise.all(files.map((file) => parser.parse(file.path, file.text))),
      parser.parse(PLANTED_PATH, PLANTED_TEXT),
    ]),
  );
  const typesTree = trees[files.indexOf(typesFile)];
  const reads = new Set<string>();
  for (const tree of trees) for (const name of featureReads(tree)) reads.add(name);
  return {
    members: workspaceFeatureMembers(typesTree, typesFile.text),
    reads,
    plantedReads: featureReads(planted),
  };
}

let scanned: Promise<Scan> | undefined;
/** The one scan every test here shares: a single parser for the files of src/workspace/ and the planted one. */
const scan = (): Promise<Scan> => {
  scanned ??= scanWorkspace();
  return scanned;
};

// The first test to run parses the files of src/workspace/ and the planted one through one `tsc --api` process: the
// whole file took 0.57 s to 0.61 s as one of four copies of it on one core with coverage. 40 s is the bound the other
// whole-tree scans set: it leaves CI's slower runners a wide margin, still reports a hung parser as this test rather
// than as the file's kill, and doubled on Windows stays above the 60 s the runner gives every test there.
const BOUND = platformTimeoutMs(40_000);

describe("WorkspaceFeatures members the embedded workspace does not read are deprecated", () => {
  test(
    "the scan finds the reads in each form it accepts, and no name in a comment, a string or another value",
    async () => {
      expect([...(await scan()).plantedReads].sort()).toEqual(PLANTED_READS);
    },
    BOUND,
  );

  test(
    "the interface and the reads are found",
    async () => {
      const { members, reads } = await scan();
      // Without members or reads the two tests below pass over nothing.
      expect(members.length, `no member of WorkspaceFeatures found in ${TYPES}`).toBeGreaterThan(0);
      expect(reads.size, `no read of a features value found under ${WORKSPACE}`).toBeGreaterThan(0);
      const names = new Set(members.map((member) => member.name));
      expect(
        [...reads].filter((name) => !names.has(name)),
        "a read names no member of WorkspaceFeatures",
      ).toEqual([]);
    },
    BOUND,
  );

  test(
    "every member that is not read carries @deprecated",
    async () => {
      const { members, reads } = await scan();
      expect(members.filter((member) => !reads.has(member.name) && !member.deprecated).map((m) => m.name)).toEqual([]);
    },
    BOUND,
  );

  test(
    "every member that is read carries no @deprecated",
    async () => {
      const { members, reads } = await scan();
      expect(members.filter((member) => reads.has(member.name) && member.deprecated).map((m) => m.name)).toEqual([]);
    },
    BOUND,
  );
});
