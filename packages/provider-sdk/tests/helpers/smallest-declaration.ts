/**
 * The members an engine that offers nothing optional must state, computed from the manifest schema: the closure the
 * SDK's smallest manifest (`src/manifest/smallest-manifest.json`) is held equal to.
 *
 * The rule walks the schema from an engine of `engines` and takes, at each node, the smallest value the node admits:
 * - a `$ref` of the form `#/$defs/<name>` is followed;
 * - a node that admits null (its `type` names `null`, its `enum` holds null, its `const` is null, or one of its `oneOf`
 *   or `anyOf` branches admits null) is null and states nothing;
 * - a `oneOf` or `anyOf` is its branch that states the fewest members, the first such branch on a tie;
 * - an array is empty, or `minItems` copies of its smallest item, so its item's members are stated under `<name>[]`;
 * - an object states each member of its `required`, recursively, and nothing else;
 * - every other node (a `const`, an `enum`, a boolean, a number, a string) is a leaf and states nothing below it.
 * A member's name is the ratchet's form (scripts/isolation-ratchet.ts): property names joined by `.`, with `[]` after
 * an array's name, rooted at `engines[]`. A node holding a keyword the rule does not read (`allOf`, `if`, `not`, ...)
 * is refused by name, so a schema change the rule cannot follow fails here and not by a wrong closure.
 */

/** A schema node, as JSON.parse answers it. */
type SchemaNode = Readonly<Record<string, unknown>>;

/** The applicator keywords the rule does not read; a node holding one is refused by name. */
const UNREAD_KEYWORDS = [
  "allOf",
  "not",
  "if",
  "then",
  "else",
  "dependentSchemas",
  "dependentRequired",
  "prefixItems",
  "contains",
  "patternProperties",
  "propertyNames",
  "minProperties",
  "$dynamicRef",
] as const;

/** The name the walk gives an engine of `engines`, the root of every member name. */
const ENGINE_ROOT = "engines[]";

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The definition a `#/$defs/<name>` reference names; any other reference, or an undefined name, is refused. */
function resolved(schema: SchemaNode, node: SchemaNode, at: string): SchemaNode {
  const reference = node.$ref;
  if (reference === undefined) return node;
  if (typeof reference !== "string" || !reference.startsWith("#/$defs/")) {
    throw new Error(`the smallest declaration's walk holds the reference ${JSON.stringify(reference)} at ${at}`);
  }
  const definitions = schema.$defs;
  const target = isObject(definitions) ? definitions[reference.slice("#/$defs/".length)] : undefined;
  if (!isObject(target)) throw new Error(`the smallest declaration's walk references ${reference} at ${at}, undefined`);
  return resolved(schema, target, at);
}

/** Whether `node` admits null by its `type`, `enum`, `const` or a `oneOf` or `anyOf` branch. */
function admitsNull(schema: SchemaNode, node: SchemaNode, at: string): boolean {
  const target = resolved(schema, node, at);
  const type = target.type;
  if (type === "null" || (Array.isArray(type) && type.includes("null"))) return true;
  if (Array.isArray(target.enum) && target.enum.includes(null)) return true;
  if (Object.hasOwn(target, "const") && target.const === null) return true;
  for (const keyword of ["oneOf", "anyOf"] as const) {
    const branches = target[keyword];
    if (Array.isArray(branches) && branches.some((branch) => admitsNull(schema, branch as SchemaNode, at))) return true;
  }
  return false;
}

/** The member names the smallest value of `node`, named `name`, states below it, in walk order. */
function statedBelow(schema: SchemaNode, node: SchemaNode, name: string): string[] {
  const target = resolved(schema, node, name);
  for (const keyword of UNREAD_KEYWORDS) {
    if (Object.hasOwn(target, keyword)) {
      throw new Error(`the smallest declaration's walk does not read the keyword ${keyword}, at ${name}`);
    }
  }
  if (admitsNull(schema, target, name)) return [];
  for (const keyword of ["oneOf", "anyOf"] as const) {
    const branches = target[keyword];
    if (!Array.isArray(branches)) continue;
    let fewest: string[] | null = null;
    for (const branch of branches) {
      const stated = statedBelow(schema, branch as SchemaNode, name);
      if (fewest === null || stated.length < fewest.length) fewest = stated;
    }
    return fewest ?? [];
  }
  if (target.type === "array") {
    const minItems = typeof target.minItems === "number" ? target.minItems : 0;
    if (minItems === 0 || !isObject(target.items)) return [];
    return statedBelow(schema, target.items, `${name}[]`);
  }
  if (target.type === "object") {
    const required = Array.isArray(target.required) ? (target.required as string[]) : [];
    const properties = isObject(target.properties) ? target.properties : {};
    const stated: string[] = [];
    for (const member of required) {
      const property = properties[member];
      if (!isObject(property)) throw new Error(`the smallest declaration's walk finds ${member} required at ${name}`);
      const memberName = `${name}.${member}`;
      stated.push(memberName, ...statedBelow(schema, property, memberName));
    }
    return stated;
  }
  return [];
}

/** The members an engine that offers nothing optional must state, sorted and each once. */
export function smallestEngineMembers(schema: SchemaNode): string[] {
  const properties = schema.properties;
  const engines = isObject(properties) ? properties.engines : undefined;
  if (!isObject(engines) || !isObject(engines.items)) {
    throw new Error("the smallest declaration's walk finds no engines[] in the schema");
  }
  return [...new Set(statedBelow(schema, engines.items, ENGINE_ROOT))].sort();
}

/**
 * The members a stated value holds, named as the walk names them below `name`: each own key of an object, and each
 * member of every item of a list under `<name>[]`, sorted and each once.
 */
export function statedMembers(value: unknown, name: string = ENGINE_ROOT): string[] {
  const found = new Set<string>();
  const visit = (current: unknown, at: string) => {
    if (Array.isArray(current)) {
      for (const item of current) visit(item, `${at}[]`);
    } else if (isObject(current)) {
      for (const [key, member] of Object.entries(current)) {
        found.add(`${at}.${key}`);
        visit(member, `${at}.${key}`);
      }
    }
  };
  visit(value, name);
  return [...found].sort();
}
