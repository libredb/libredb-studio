/**
 * Every member of `StudioWorkspaceProps` (src/workspace/types.ts) that carries `@deprecated` is named nowhere else
 * under src/workspace/, and `onTestConnection`, which the workspace never reads, carries it (#3742).
 *
 * The interface is published in `@libredb/studio` and implemented by hosts outside this repository, so a prop that is
 * declared but never read is a promise the type makes and the workspace does not keep; the doc comment is where a host
 * reads that, as for the unread `WorkspaceFeatures` members (tests/unit/workspace-features-deprecated.test.ts). A prop
 * that becomes real loses its mark, and one that stays unread goes away in the next major (#3702).
 *
 * A name is found in the syntax trees of every `.ts` and `.tsx` file under src/workspace/, never in their text, so a
 * comment or a string that names a prop is not one: any identifier spelled as a deprecated member (a destructured key,
 * a property access, a JSX attribute) counts, and so does a string key that names one (`props["name"]`, a quoted or
 * computed destructured key), except the member's own declaration in the interface. `StudioWorkspace`
 * hands its props on to `StudioWorkspaceView` by spread, which names none. A prop handed to a module outside
 * src/workspace/ is not followed.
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

/** The props the workspace is known not to read, each of which must carry the mark. */
const UNREAD = ["onTestConnection"];

/** A file that names a deprecated prop in each form the scan counts, and in a comment and a string, which it does not. */
const PLANTED_PATH = `${WORKSPACE}/planted-prop-reads.tsx`;
const PLANTED_TEXT = `
export function A({ onTestConnection }: Props) { return onTestConnection; }
export const b = (props: Props) => props.onTestConnection;
export const c = (props: Props) => <Child onTestConnection={props.other} />;
// onTestConnection in a comment
export const d = "onTestConnection";
export const e = (props: Props) => props["onTestConnection"];
export const f = (props: Props) => props[\`onTestConnection\`];
export function G({ "onTestConnection": testIt }: Props) { return testIt; }
export function H({ ["onTestConnection"]: testIt }: Props) { return testIt; }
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

interface Scan {
  readonly members: readonly Member[];
  readonly uses: readonly string[];
  readonly planted: ts.SourceFile;
}

async function scanWorkspace(): Promise<Scan> {
  const paths = readdirSync(join(ROOT, WORKSPACE), { recursive: true, encoding: "utf8" })
    .filter((file) => /\.tsx?$/.test(file))
    .map((file) => `${WORKSPACE}/${file.replaceAll("\\", "/")}`)
    .sort();
  const files = paths.map((path) => ({ path, text: readFileSync(join(ROOT, path), "utf8") }));
  const typesIndex = paths.indexOf(TYPES);
  if (typesIndex === -1) throw new Error(`${TYPES} is not under ${WORKSPACE}`);
  const [trees, planted] = await withSyntaxParser((parser) =>
    Promise.all([
      Promise.all(files.map((file) => parser.parse(file.path, file.text))),
      parser.parse(PLANTED_PATH, PLANTED_TEXT),
    ]),
  );
  const members = propsMembers(trees[typesIndex], files[typesIndex].text);
  const deprecated = new Set(members.filter((member) => member.deprecated).map((member) => member.name));
  const declarations = new Set(members.map((member) => member.declaration));
  return {
    members,
    uses: trees.flatMap((tree, index) => namedUses(tree, paths[index], deprecated, declarations)),
    planted,
  };
}

// One `tsc --api` process parses the files of src/workspace/ once, before the tests read the result; 40 s is the bound
// tests/unit/workspace-features-deprecated.test.ts sets for the same parse.
const BOUND = platformTimeoutMs(40_000);

let scan: Scan;
beforeAll(async () => {
  scan = await scanWorkspace();
}, BOUND);

describe("StudioWorkspaceProps members the embedded workspace does not read are deprecated", () => {
  test("the scan finds a prop named in each form it counts, and not in a comment or a string", () => {
    expect(namedUses(scan.planted, PLANTED_PATH, new Set(UNREAD), new Set())).toEqual([
      `${PLANTED_PATH}:2: onTestConnection`,
      `${PLANTED_PATH}:2: onTestConnection`,
      `${PLANTED_PATH}:3: onTestConnection`,
      `${PLANTED_PATH}:4: onTestConnection`,
      `${PLANTED_PATH}:7: onTestConnection`,
      `${PLANTED_PATH}:8: onTestConnection`,
      `${PLANTED_PATH}:9: onTestConnection`,
      `${PLANTED_PATH}:10: onTestConnection`,
    ]);
  });

  test("the interface is found, with the props it declares", () => {
    expect(scan.members.map((member) => member.name)).toContain("onQueryExecute");
  });

  test("each prop the workspace does not read carries @deprecated", () => {
    const marked = scan.members.filter((member) => member.deprecated).map((member) => member.name);
    expect(UNREAD.filter((name) => !marked.includes(name))).toEqual([]);
  });

  test("no file under src/workspace/ names a deprecated prop beside its declaration", () => {
    expect(scan.uses, "a deprecated prop is read: drop its @deprecated and its note").toEqual([]);
  });
});
