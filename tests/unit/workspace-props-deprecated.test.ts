/**
 * Every member of `StudioWorkspaceProps` (src/workspace/types.ts) that no file under src/workspace/ names carries
 * `@deprecated` in its doc comment, and every member that carries it is named nowhere there (#3742, #3702).
 *
 * The interface is published in `@libredb/studio` and implemented by hosts outside this repository, so a prop that is
 * declared but never read is a promise the type makes and the workspace does not keep; the doc comment is where a host
 * reads that, as for an unread `WorkspaceFeatures` member (tests/unit/workspace-features-deprecated.test.ts). A prop
 * that stops being read is marked until the next major removes it, and a marked prop that becomes real loses its mark.
 *
 * A name is found in the syntax trees of every `.ts` and `.tsx` file under src/workspace/, never in their text, so a
 * comment or a string that names a prop is not one: any identifier spelled as a member (a destructured key, a property
 * access, a JSX attribute) counts, and so does a string key that names one (`props["name"]`, a quoted or computed
 * destructured key), except the member's own declaration in the interface. `StudioWorkspace` hands its props on to
 * `StudioWorkspaceView` by spread, which names none. The check goes by name, so it finds a prop that is named nowhere
 * and not one whose name another identifier shares, nor one that is named and has no effect. A prop handed to a module
 * outside src/workspace/ is not followed.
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
const PROPS = "StudioWorkspaceProps";

/** The prop the planted file names: no member of the real interface, so the planted cases do not move with it. */
const PLANTED_NAMES = new Set(["onPlanted"]);

/** A file that names a prop in each form the scan counts, and in a comment and a string, which it does not. */
const PLANTED_PATH = `${WORKSPACE}/planted-prop-reads.tsx`;
const PLANTED_TEXT = `
export function A({ onPlanted }: Props) { return onPlanted; }
export const b = (props: Props) => props.onPlanted;
export const c = (props: Props) => <Child onPlanted={props.other} />;
// onPlanted in a comment
export const d = "onPlanted";
export const e = (props: Props) => props["onPlanted"];
export const f = (props: Props) => props[\`onPlanted\`];
export function G({ "onPlanted": testIt }: Props) { return testIt; }
export function H({ ["onPlanted"]: testIt }: Props) { return testIt; }
`;

/**
 * An interface in the shape of `StudioWorkspaceProps` with one member for each pairing of marked or unmarked with named
 * or unnamed, and below it the code that names two of them, for the two rules.
 */
const PLANTED_INTERFACE_PATH = `${WORKSPACE}/planted-props.ts`;
const PLANTED_INTERFACE_TEXT = `
export interface StudioWorkspaceProps {
  named: string;
  /** @deprecated Named all the same. */
  markedAndNamed?: string;
  /** @deprecated Named nowhere. */
  markedAndUnnamed?: string;
  unmarkedAndUnnamed?: string;
}
export const view = ({ named, markedAndNamed }: StudioWorkspaceProps) => [named, markedAndNamed];
`;

/** A member of `StudioWorkspaceProps` and whether its last doc comment carries `@deprecated` at the start of a line. */
interface Member {
  readonly name: string;
  readonly deprecated: boolean;
  /** The member's own name node, which is not a use of it. */
  readonly declaration: ts.Node;
}

function propsMembers(tree: ts.SourceFile, text: string): Member[] {
  const members: Member[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isInterfaceDeclaration(node) && node.name.text === PROPS) {
      for (const member of node.members) {
        if (!ts.isPropertySignatureDeclaration(member) || !ts.isIdentifier(member.name)) continue;
        const docs = (ts.getLeadingCommentRanges(text, member.pos) ?? [])
          .map((range) => text.slice(range.pos, range.end))
          .filter((comment) => comment.startsWith("/**"));
        const doc = docs.at(-1) ?? "";
        members.push({
          name: member.name.text,
          deprecated: /^\s*\*?\s*@deprecated\b/m.test(doc.replace(/^\/\*\*/, "")),
          declaration: member.name,
        });
      }
      return;
    }
    node.forEachChild(visit);
  };
  visit(tree);
  return members;
}

/**
 * The text of `node` where it names a member by a literal key: a string literal or substitution-free template that is
 * an element access argument, or a binding element's property name, quoted or computed (`{ ["name"]: alias }`).
 */
function literalKey(node: ts.Node): string | undefined {
  if (!ts.isStringLiteral(node) && !ts.isNoSubstitutionTemplateLiteral(node)) return undefined;
  const parent = node.parent;
  const isKey =
    (ts.isElementAccessExpression(parent) && parent.argumentExpression === node) ||
    (ts.isBindingElement(parent) && parent.propertyName === node) ||
    (ts.isComputedPropertyName(parent) && ts.isBindingElement(parent.parent) && parent.parent.propertyName === parent);
  return isKey ? node.text : undefined;
}

/**
 * Each identifier or literal key (see `literalKey`) in `tree`, at `path`, spelled as one of `names` and not in `skip`,
 * as `path:line: name`.
 */
function namedUses(tree: ts.SourceFile, path: string, names: ReadonlySet<string>, skip: ReadonlySet<ts.Node>) {
  const uses: string[] = [];
  const visit = (node: ts.Node): void => {
    const name = ts.isIdentifier(node) ? node.text : literalKey(node);
    if (name !== undefined && names.has(name) && !skip.has(node)) {
      uses.push(`${path}:${tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1}: ${name}`);
    }
    node.forEachChild(visit);
  };
  visit(tree);
  return uses;
}

/** The members no entry of `uses` (see `namedUses`) names and that carry no mark, by name. */
function unnamedAndUnmarked(members: readonly Member[], uses: readonly string[]): string[] {
  return members
    .filter((member) => !member.deprecated && !uses.some((use) => use.endsWith(`: ${member.name}`)))
    .map((member) => member.name);
}

/** The entries of `uses` that name a member that carries the mark. */
function usesOfMarked(members: readonly Member[], uses: readonly string[]): string[] {
  const marked = members.filter((member) => member.deprecated).map((member) => member.name);
  return uses.filter((use) => marked.some((name) => use.endsWith(`: ${name}`)));
}

interface Scan {
  readonly members: readonly Member[];
  /** Each name of a member in the real files, beside its declaration, as `path:line: name`. */
  readonly uses: readonly string[];
  readonly planted: ts.SourceFile;
  readonly plantedInterface: ts.SourceFile;
}

async function scanWorkspace(): Promise<Scan> {
  const paths = readdirSync(join(ROOT, WORKSPACE), { recursive: true, encoding: "utf8" })
    .filter((file) => /\.tsx?$/.test(file))
    .map((file) => `${WORKSPACE}/${file.replaceAll("\\", "/")}`)
    .sort();
  const files = paths.map((path) => ({ path, text: readFileSync(join(ROOT, path), "utf8") }));
  const typesIndex = paths.indexOf(TYPES);
  if (typesIndex === -1) throw new Error(`${TYPES} is not under ${WORKSPACE}`);
  const [trees, planted, plantedInterface] = await withSyntaxParser((parser) =>
    Promise.all([
      Promise.all(files.map((file) => parser.parse(file.path, file.text))),
      parser.parse(PLANTED_PATH, PLANTED_TEXT),
      parser.parse(PLANTED_INTERFACE_PATH, PLANTED_INTERFACE_TEXT),
    ]),
  );
  const members = propsMembers(trees[typesIndex], files[typesIndex].text);
  const names = new Set(members.map((member) => member.name));
  const declarations = new Set(members.map((member) => member.declaration));
  return {
    members,
    uses: trees.flatMap((tree, index) => namedUses(tree, paths[index], names, declarations)),
    planted,
    plantedInterface,
  };
}

// One `tsc --api` process parses the files of src/workspace/ once, before the tests read the result; 40 s is the bound
// tests/unit/workspace-features-deprecated.test.ts sets for the same parse.
const BOUND = platformTimeoutMs(40_000);

let scan: Scan;
beforeAll(async () => {
  scan = await scanWorkspace();
}, BOUND);

describe("StudioWorkspaceProps members the embedded workspace does not name are deprecated", () => {
  test("the scan finds a prop named in each form it counts, and not in a comment or a string", () => {
    expect(namedUses(scan.planted, PLANTED_PATH, PLANTED_NAMES, new Set())).toEqual([
      `${PLANTED_PATH}:2: onPlanted`,
      `${PLANTED_PATH}:2: onPlanted`,
      `${PLANTED_PATH}:3: onPlanted`,
      `${PLANTED_PATH}:4: onPlanted`,
      `${PLANTED_PATH}:7: onPlanted`,
      `${PLANTED_PATH}:8: onPlanted`,
      `${PLANTED_PATH}:9: onPlanted`,
      `${PLANTED_PATH}:10: onPlanted`,
    ]);
  });

  test("a planted member that is unnamed and unmarked, and one that is marked and named, are each found", () => {
    const members = propsMembers(scan.plantedInterface, PLANTED_INTERFACE_TEXT);
    const names = new Set(members.map((member) => member.name));
    const declarations = new Set(members.map((member) => member.declaration));
    const uses = namedUses(scan.plantedInterface, PLANTED_INTERFACE_PATH, names, declarations);
    expect(unnamedAndUnmarked(members, uses)).toEqual(["unmarkedAndUnnamed"]);
    expect(usesOfMarked(members, uses)).toEqual([
      `${PLANTED_INTERFACE_PATH}:10: markedAndNamed`,
      `${PLANTED_INTERFACE_PATH}:10: markedAndNamed`,
    ]);
  });

  test("the interface is found, with the props it declares", () => {
    expect(scan.members.map((member) => member.name)).toContain("onQueryExecute");
  });

  test("every prop no file under src/workspace/ names carries @deprecated", () => {
    expect(
      unnamedAndUnmarked(scan.members, scan.uses),
      "a prop is named nowhere under src/workspace/: read it, or mark it @deprecated until the next major removes it",
    ).toEqual([]);
  });

  test("no file under src/workspace/ names a deprecated prop beside its declaration", () => {
    expect(
      usesOfMarked(scan.members, scan.uses),
      "a deprecated prop is named: drop its @deprecated and its note, or stop naming it",
    ).toEqual([]);
  });
});
