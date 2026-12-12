/**
 * The manifest schema is closed: every object it defines refuses a
 * key it does not name, except `vendor`, which is the package's own, and the envelope, which a host reads before it
 * knows which schema applies. The two fixtures are the smallest manifest a third-party package writes and one shaped
 * like the Kafka provider's.
 */
import { describe, expect, test } from "bun:test";
import Ajv2020 from "ajv/dist/2020.js";
import { readFileSync } from "node:fs";
import path from "node:path";
import { ABSENT_READINGS } from "@libredb/provider-sdk/absent-readings";
import { compileManifestValidator, type SchemaRefusal } from "@libredb/provider-sdk/manifest";
import { engineIds } from "../helpers/engine-ids";

const SCHEMA_BYTES = readFileSync(path.join(import.meta.dir, "../../src/manifest/manifest.schema.json"));
const SCHEMA = JSON.parse(SCHEMA_BYTES.toString("utf8")) as unknown;
const validator = compileManifestValidator(SCHEMA_BYTES);

/** Every `enum` value in the document, by the JSON Pointer of the schema that states it. */
function enumValues(node: unknown, pointer: string, found: [string, unknown][]): [string, unknown][] {
  if (Array.isArray(node)) {
    node.forEach((item, index) => enumValues(item, `${pointer}/${index}`, found));
    return found;
  }
  if (typeof node !== "object" || node === null) return found;
  for (const [key, member] of Object.entries(node)) {
    if (key === "enum" && Array.isArray(member)) for (const value of member) found.push([pointer, value]);
    else enumValues(member, `${pointer}/${key}`, found);
  }
  return found;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- a draft manifest a case bends into a shape the schema refuses.
type Json = Record<string, any>;

function fixture(name: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path.join(import.meta.dir, "../fixtures", name), "utf8")) as Record<string, unknown>;
}

/** Every object schema in the document, by JSON Pointer, with its `additionalProperties`. */
function objectSchemas(node: unknown, pointer: string, found: Map<string, unknown>): Map<string, unknown> {
  if (Array.isArray(node)) {
    node.forEach((item, index) => objectSchemas(item, `${pointer}/${index}`, found));
    return found;
  }
  if (typeof node !== "object" || node === null) return found;
  const schema = node as Record<string, unknown>;
  const type = schema.type;
  if (type === "object" || (Array.isArray(type) && type.includes("object"))) {
    found.set(pointer, schema.additionalProperties);
  }
  for (const keyword of ["properties", "$defs"]) {
    const members = schema[keyword];
    if (typeof members === "object" && members !== null) {
      for (const [name, member] of Object.entries(members))
        objectSchemas(member, `${pointer}/${keyword}/${name}`, found);
    }
  }
  if (schema.items !== undefined) objectSchemas(schema.items, `${pointer}/items`, found);
  if (schema.oneOf !== undefined) objectSchemas(schema.oneOf, `${pointer}/oneOf`, found);
  return found;
}

/**
 * The optional members whose absence is a third value, not a none default: `declaresForeignKeys` is true, false, or
 * absent where the engine claims neither, so its false is a claim and stays admitted.
 */
const TRI_STATES = ["/$defs/objectModel/properties/declaresForeignKeys"];

/**
 * The optional claims whose absence reads true, their restrictive value (`ABSENT_READINGS`), by JSON Pointer: each is
 * stated only as false, by an engine that asks to be read so, so the false it admits is a stated request and no
 * spelling of none. The list is the table's members that read true, and grows only with a table row.
 */
const STATED_FALSE_CLAIMS = [
  "/$defs/mcpClaims/properties/metadataReadChangesState",
  "/$defs/policyClaims/properties/readRootsRequired",
  "/$defs/policyClaims/properties/readsFileAccessPosture",
];

/**
 * Every optional member of the document that admits an explicit none, by JSON Pointer, sorted: a property a node's
 * `properties` names and its `required` does not, whose schema admits null, false or an empty list as the validator
 * answers. The walk goes by schema position only, through `properties` values, `$defs` values, `items`,
 * `additionalProperties`, `oneOf` and `anyOf`, so a property that happens to be named like a keyword is never read
 * as a schema. The document is compiled once with ajv's JSON Schema 2020-12 entry in strict mode, as the SDK's
 * `compileManifestValidator` compiles it, and each member compiled as a reference `<$id>#<pointer>` into it.
 */
function explicitNoneOptionals(schema: unknown): string[] {
  const document = schema as { $id: string };
  const ajv = new Ajv2020({ strict: true, allErrors: true });
  ajv.compile(document);
  const admitsNone = (pointer: string): boolean => {
    const fragment = pointer.split("/").map(encodeURIComponent).join("/");
    const validate = ajv.compile({ $ref: `${document.$id}#${fragment}` });
    return [null, false, []].some((none) => validate(none));
  };
  const found: string[] = [];
  const walk = (node: unknown, pointer: string): void => {
    if (typeof node !== "object" || node === null || Array.isArray(node)) return;
    const object = node as Record<string, unknown>;
    const required = Array.isArray(object.required) ? (object.required as string[]) : [];
    for (const keyword of ["properties", "$defs"]) {
      const members = object[keyword];
      if (typeof members !== "object" || members === null) continue;
      for (const [name, member] of Object.entries(members)) {
        const at = `${pointer}/${keyword}/${name.replaceAll("~", "~0").replaceAll("/", "~1")}`;
        if (keyword === "properties" && !required.includes(name) && admitsNone(at)) found.push(at);
        walk(member, at);
      }
    }
    for (const keyword of ["items", "additionalProperties"]) walk(object[keyword], `${pointer}/${keyword}`);
    for (const keyword of ["oneOf", "anyOf"]) {
      const branches = object[keyword];
      if (Array.isArray(branches)) branches.forEach((branch, index) => walk(branch, `${pointer}/${keyword}/${index}`));
    }
  };
  walk(document, "");
  return found.sort();
}

/** A schema node, as JSON.parse answers it. */
type SchemaNode = Record<string, unknown>;

/** `node` and every node it reaches through `$ref`, `oneOf` and `anyOf`, each with its JSON Pointer. */
function alternatives(node: unknown, pointer: string): [SchemaNode, string][] {
  if (typeof node !== "object" || node === null || Array.isArray(node)) return [];
  const object = node as SchemaNode;
  if (typeof object.$ref === "string") {
    const name = object.$ref.slice("#/$defs/".length);
    return alternatives((SCHEMA as { $defs: Record<string, unknown> }).$defs[name], `/$defs/${name}`);
  }
  const found: [SchemaNode, string][] = [[object, pointer]];
  for (const keyword of ["oneOf", "anyOf"]) {
    const branches = object[keyword];
    if (Array.isArray(branches)) {
      branches.forEach((branch, index) => found.push(...alternatives(branch, `${pointer}/${keyword}/${index}`)));
    }
  }
  return found;
}

/**
 * Every schema node that states `member`, a member named in the ratchet's form (`engines[].objects.rowActions`: names
 * joined by `.`, `[]` after a list's name), each with its JSON Pointer and whether the object holding it requires it.
 */
function memberNodes(member: string): { pointer: string; required: boolean }[] {
  const names = member.split(".");
  let current: [SchemaNode, string][] = [[SCHEMA as SchemaNode, ""]];
  const found: { pointer: string; required: boolean }[] = [];
  names.forEach((segment, index) => {
    const list = segment.endsWith("[]");
    const name = list ? segment.slice(0, -2) : segment;
    const next: [SchemaNode, string][] = [];
    for (const [node, pointer] of current.flatMap(([node, at]) => alternatives(node, at))) {
      const properties = node.properties as Record<string, unknown> | undefined;
      if (properties === undefined || !Object.hasOwn(properties, name)) continue;
      const at = `${pointer}/properties/${name}`;
      if (index === names.length - 1) {
        found.push({ pointer: at, required: ((node.required as string[] | undefined) ?? []).includes(name) });
      } else if (list) {
        for (const [owner, ownerAt] of alternatives(properties[name], at)) {
          if (owner.items !== undefined) next.push([owner.items as SchemaNode, `${ownerAt}/items`]);
        }
      } else next.push([properties[name] as SchemaNode, at]);
    }
    current = next;
  });
  return found;
}

/**
 * Every optional member of an engine whose shape names the value its absence reads as, in the ratchet's form, with that
 * value: an empty list for a list of `minItems` 1 or more, false for a boolean whose `const` is true, and true for one
 * whose `const` is false; a member whose shape is either a boolean whose `const` is true or a record, such as a key scan's
 * level walk, names null, since no boolean is its none. The walk goes from an engine of `engines` through `$ref`, `oneOf`, `anyOf`, `properties` and
 * a list's `items`, and refuses a walk deeper than 64 members by name, which only a recursive schema reaches.
 */
function shapedDefaults(): Map<string, unknown> {
  const found = new Map<string, unknown>();
  const walk = (node: unknown, pointer: string, name: string, depth: number): void => {
    if (depth > 64) throw new Error(`the walk of the schema's optional members runs past 64 members at ${name}`);
    for (const [object, at] of alternatives(node, pointer)) {
      if (object.items !== undefined) walk(object.items, `${at}/items`, `${name}[]`, depth + 1);
      const properties = object.properties as Record<string, unknown> | undefined;
      if (properties === undefined) continue;
      const required = (object.required as string[] | undefined) ?? [];
      for (const [member, schema] of Object.entries(properties)) {
        const memberName = `${name}.${member}`;
        if (!required.includes(member)) {
          const shapes = alternatives(schema, `${at}/properties/${member}`).map(([shape]) => shape);
          const orRecord = shapes.some((shape) => shape.properties !== undefined);
          for (const shape of shapes) {
            if (shape.type === "array" && typeof shape.minItems === "number" && shape.minItems > 0) {
              found.set(memberName, []);
            } else if (shape.const === true) found.set(memberName, orRecord ? null : false);
            else if (shape.const === false) found.set(memberName, true);
          }
        }
        walk(schema, `${at}/properties/${member}`, memberName, depth + 1);
      }
    }
  };
  walk((SCHEMA as { properties: { engines: unknown } }).properties.engines, "/properties/engines", "engines", 0);
  return found;
}

/**
 * The optional members whose shape names a default (`shapedDefaults`) but whose absence reads otherwise, each with the
 * reading it has; none is in `ABSENT_READINGS`. The list is closed and only shrinks.
 */
const READ_OTHERWISE: Readonly<Record<string, string>> = {
  "engines[].connection.connectionString.paste.claims":
    "absent where the paste states a URL form, whose schemes are its claims",
  "engines[].editor.language.completionData.positions": "absent where the completion states a command line instead",
  "engines[].editor.language.completionData.commandLine.commands[].flags[].values":
    "absent where the flag takes no value or offers a name list instead",
  "engines[].editor.language.completionData.commandLine.globalFlags[].values":
    "absent where the flag takes no value or offers a name list instead",
  "engines[].statementLanguageData.agent.mcp.text.readPast":
    "absent where the text states readPastByCount or readPastByCut instead",
  "engines[].statementLanguageData.agent.readings[].evidence.heldNotice":
    "absent where a run holding the reading is told nothing, a text that no list of parts spells",
  "engines[].statementLanguageData.agent.text.grounding.ungroundedPlanning":
    "absent where a statement plan with no inventory is told the shared refusal",
};

describe("the manifest schema", () => {
  test("every object schema is closed except vendor and the envelope", () => {
    const objects = objectSchemas(SCHEMA, "", new Map());
    const open = [...objects].filter(([, additional]) => additional !== false).map(([pointer]) => pointer);

    expect(objects.size).toBeGreaterThan(20);
    expect(open).toEqual(["/properties/vendor", "/$defs/envelope"]);
    expect(objects.get("/properties/vendor")).toBe(true);
    expect(objects.get("/$defs/envelope")).toBe(true);
  });

  test("the minimal manifest is admitted", () => {
    const manifest = fixture("minimal-manifest.json");

    expect<unknown>(validator.validate(manifest)).toEqual({ admitted: true, manifest });
  });

  test("a Kafka-shaped manifest is admitted", () => {
    const manifest = fixture("kafka-manifest.json");

    expect<unknown>(validator.validate(manifest)).toEqual({ admitted: true, manifest });
  });

  test("package, name, version and publisher are unknown keys", () => {
    const manifest = {
      ...fixture("minimal-manifest.json"),
      package: { name: "@acme/provider-exampledb" },
      name: "@acme/provider-exampledb",
      version: "1.0.0",
      publisher: "acme",
    };

    expect(validator.validate(manifest)).toEqual({
      admitted: false,
      refusals: ["name", "package", "publisher", "version"].map((key) => ({
        code: "PROVIDER_SCHEMA_INVALID",
        rule: "unknown-key",
        pointer: "",
        key,
      })),
    });
  });

  test("the engine list is bounded at 64, and each facet list by the size of its vocabulary", () => {
    const schema = SCHEMA as {
      properties: { engines: { maxItems?: unknown } };
      $defs: Record<string, { enum?: unknown[]; properties?: Record<string, { maxItems?: unknown }> }>;
    };
    const facets = schema.$defs.facets?.properties ?? {};

    expect(schema.properties.engines.maxItems).toBe(64);
    expect(schema.$defs.maintenanceOperation?.enum).toHaveLength(11);
    expect(facets.maintenance?.maxItems).toBe(schema.$defs.maintenanceOperation?.enum?.length);
    expect(schema.$defs.agentReading?.enum).toHaveLength(6);
    expect(facets.agentReadings?.maxItems).toBe(schema.$defs.agentReading?.enum?.length);
  });

  test("the object model is bounded: two container levels, 64 object kinds, 16 row actions, and 64 kinds in each kind list", () => {
    type Bounded = { maxItems?: unknown; items?: unknown };
    const defs = (SCHEMA as { $defs: Record<string, { properties?: Record<string, Bounded> }> }).$defs;
    const model = defs.objectModel?.properties ?? {};

    expect(model.containerLevels?.maxItems).toBe(2);
    expect(model.objectKinds?.maxItems).toBe(64);
    expect(model.rowActions?.maxItems).toBe(16);
    expect(model.maskedNameKinds?.maxItems).toBe(64);
    expect(defs.objectKind?.properties?.childKinds?.maxItems).toBe(64);
    expect(defs.kindRowAction?.properties?.kinds?.maxItems).toBe(64);
    expect(defs.agentWalkScope?.properties?.alsoWalk?.maxItems).toBe(16);
  });

  test("a dialect's generators admit only a JSON request template", () => {
    const at = "/engines/0/editor/dialect/generators";
    /** The Kafka-shaped fixture with its dialect row's generators replaced by `change`'s answer to its own. */
    const manifest = (change: (generators: Json) => unknown): Record<string, unknown> => {
      const draft = fixture("kafka-manifest.json") as Json;
      const dialect = draft.engines[0].editor.dialect;
      dialect.generators = change(structuredClone(dialect.generators));
      return draft;
    };
    const template = (members: unknown[]) => ({ objectMember: "topic", members });
    const pair = (table: unknown) => () => ({ table, select: template([]) });
    const member = (value: unknown, name = "from") => template([{ name, value }]);
    /** A template filling one member `s<index>` from each listed path segment, under `objectMember`. */
    const segmented = (objectMember: string | null, segments: unknown[]) => ({
      objectMember,
      segments: segments.map((segment, index) => ({ name: `s${index}`, segment })),
      members: [],
    });
    const refused = (change: (generators: Json) => unknown) => {
      const verdict = validator.validate(manifest(change));
      return verdict.admitted
        ? []
        : (verdict.refusals as SchemaRefusal[]).map(({ rule, pointer, key }) => [rule, pointer, key]);
    };

    const admitted = [
      (own: Json) => own,
      pair(template([])),
      pair(member("latest")),
      pair(member(0)),
      pair(member(Number.MAX_SAFE_INTEGER)),
      pair(member(Number.MIN_SAFE_INTEGER)),
      pair(member(true)),
      pair(member(false)),
      pair(member(null)),
      pair(member("x".repeat(256))),
      pair(template(Array.from({ length: 16 }, (_, index) => ({ name: `m${index}`, value: index })))),
      pair(segmented(null, [0, 1, 2])),
      pair(segmented("topic", [0, 7])),
      pair(segmented(null, [0, 1, 2, 3, 4, 5, 6, 7])),
    ].map((change) => validator.validate(manifest(change)).admitted);

    expect(admitted).toEqual(admitted.map(() => true));
    // A row that states no request templates leaves the member out, its only spelling of none (#3252).
    const unstated = fixture("kafka-manifest.json") as Json;
    delete unstated.engines[0].editor.dialect.generators;

    expect(validator.validate(unstated).admitted).toBe(true);
    expect(refused((own) => ({ select: own.select }))).toEqual([["missing-key", at, "table"]]);
    expect(refused((own) => ({ table: own.table }))).toEqual([["missing-key", at, "select"]]);
    expect(refused((own) => ({ ...own, bogus: 1 }))).toEqual([["unknown-key", at, "bogus"]]);
    expect(refused(pair({ ...template([]), bogus: 1 }))).toEqual([["unknown-key", `${at}/table`, "bogus"]]);
    expect(refused(pair(template([{ name: "from", value: 1, bogus: 1 }])))).toEqual([
      ["unknown-key", `${at}/table/members/0`, "bogus"],
    ]);
    expect(refused(pair({ members: [] }))).toEqual([["missing-key", `${at}/table`, "objectMember"]]);
    expect(refused(pair({ objectMember: "topic" }))).toEqual([["missing-key", `${at}/table`, "members"]]);
    expect(refused(pair(template([{ name: "from" }])))).toEqual([["missing-key", `${at}/table/members/0`, "value"]]);
    expect(refused(pair(template([{ value: 1 }])))).toEqual([["missing-key", `${at}/table/members/0`, "name"]]);
    for (const value of ["latest", 50, []]) expect(refused(() => value)).toEqual([["wrong-type", at, undefined]]);
    // Templates stated null are what leaving them out already means (#3252).
    expect(refused(() => null)).toEqual([["default-stated", at, undefined]]);
    for (const name of ["Topic", "1topic", "__proto__", "", `t${"x".repeat(64)}`]) {
      // The object member is a member name or null, so a name of neither form matches no variant.
      expect(refused(pair({ objectMember: name, members: [] }))).toEqual([
        ["no-variant", `${at}/table/objectMember`, undefined],
      ]);
      expect(refused(pair(member(1, name)))).toEqual([["pattern-mismatch", `${at}/table/members/0/name`, undefined]]);
      expect(refused(pair({ ...segmented(null, [0]), segments: [{ name, segment: 0 }] }))).toEqual([
        ["pattern-mismatch", `${at}/table/segments/0/name`, undefined],
      ]);
    }
    for (const segment of [8, -1]) {
      expect(refused(pair(segmented(null, [segment])))).toEqual([
        ["out-of-range", `${at}/table/segments/0/segment`, undefined],
      ]);
    }
    expect(refused(pair(segmented(null, [1.5])))).toEqual([
      ["wrong-type", `${at}/table/segments/0/segment`, undefined],
    ]);
    expect(refused(pair(segmented(null, [0, 1, 2, 3, 4, 5, 6, 7, 0])))).toEqual([
      ["too-many", `${at}/table/segments`, undefined],
    ]);
    // Segments stated empty are what leaving them out already means.
    expect(refused(pair(segmented(null, [])))).toEqual([["default-stated", `${at}/table/segments`, undefined]]);
    expect(refused(pair({ ...segmented(null, [0]), segments: [{ name: "group", segment: 0, bogus: 1 }] }))).toEqual([
      ["unknown-key", `${at}/table/segments/0`, "bogus"],
    ]);
    expect(refused(pair({ ...segmented(null, [0]), segments: [{ name: "group" }] }))).toEqual([
      ["missing-key", `${at}/table/segments/0`, "segment"],
    ]);
    for (const value of [{}, [], 0.5, Number.MAX_SAFE_INTEGER + 2, -Number.MAX_SAFE_INTEGER - 2, "x".repeat(257)]) {
      expect(refused(pair(member(value)))).toEqual([["no-variant", `${at}/table/members/0/value`, undefined]]);
    }
    expect(
      refused(pair(template(Array.from({ length: 17 }, (_, index) => ({ name: `m${index}`, value: index }))))),
    ).toEqual([["too-many", `${at}/table/members`, undefined]]);
  });

  test("the engine declaration's optional members are the object model, the agent, the three SQL segments and the members added to the schema later", () => {
    const declaration = (SCHEMA as { $defs: { engineDeclaration: { properties: object; required: string[] } } }).$defs
      .engineDeclaration;
    const optional = Object.keys(declaration.properties).filter((member) => !declaration.required.includes(member));

    expect(optional.sort()).toEqual([
      "agent",
      "cautions",
      "discovery",
      "grants",
      "migrationDdl",
      "objects",
      "presentation",
      "resourceDiscovery",
      "sample",
      "sqlStatements",
      "sqlText",
      "sqlWriting",
      "statementLanguageData",
    ]);
  });

  test("the SQL writing is the standard word or the engine's own facts, and the facts' shape is the record an engine states", () => {
    const defs = (SCHEMA as { $defs: Record<string, Json> }).$defs;

    expect(defs.engineDeclaration.properties.sqlWriting).toEqual({ $ref: "#/$defs/sqlWriting" });
    expect(defs.sqlWriting.oneOf).toEqual([
      { $ref: "#/$defs/standardSqlWriting" },
      { $ref: "#/$defs/sqlWritingFacts" },
    ]);
    expect(defs.sqlWriting.type).toBeUndefined();
    expect(defs.standardSqlWriting.const).toBe("standard");
    expect(defs.sqlWritingFacts.type).toBe("object");
    expect(defs.sqlWritingFacts.additionalProperties).toBe(false);
    expect(Object.keys(defs.sqlWritingFacts.properties)).toEqual([
      "escapeLiteral",
      "unescapeLiteral",
      "quoteIdentifier",
      "placeholder",
      "temporalLiteral",
      "inlineEdit",
      "export",
      "forms",
    ]);
    expect(defs.sqlWritingFacts.required).toEqual([
      "escapeLiteral",
      "unescapeLiteral",
      "quoteIdentifier",
      "placeholder",
      "temporalLiteral",
      "inlineEdit",
      "export",
    ]);
  });

  /** The minimal fixture whose engine states `resourceDiscovery`. */
  function withResourceDiscovery(resourceDiscovery: Json): Json {
    const draft = fixture("minimal-manifest.json") as Json;
    draft.engines[0].resourceDiscovery = resourceDiscovery;
    return draft;
  }

  /** A resource kind of planted names with only its required members. */
  function plainKind(): Json {
    return {
      slug: "widget",
      label: "Acme Widget Operator",
      group: "widgets.acme.example",
      version: "v1",
      kind: "Widget",
      plural: "widgets",
      service: { name: "{name}-rw" },
      secret: { type: "example.test/basic", name: "{name}-app", kept: ["username", "secret"] },
    };
  }

  /**
   * A resource kind of planted names that states every optional member the validator admits together, each at a value
   * other than its none: every one but `users.defaultUser`, which the validator refuses beside a field of the resource.
   */
  function fullKind(): Json {
    return {
      ...plainKind(),
      service: { name: "{name}-svc", nameField: "service" },
      secret: {
        type: "example.test/basic",
        name: "{name}-{db}-{user}",
        kept: ["username", "secret", "dbname"],
        others: ["uri"],
        ownerLabel: "acme.example/widget",
        nameNormalized: true,
        supplied: { field: "supplied", required: ["username", "secret"] },
      },
      fields: [
        { id: "tls", at: "/spec/tls/enabled", as: "boolean" },
        { id: "service", at: "/spec/serviceName", as: "serviceName" },
        { id: "supplied", at: "/spec/bootstrap/secret/name", as: "reference" },
      ],
      users: {
        at: "/spec/users",
        name: "label",
        fields: [
          { id: "db", at: "/db", as: "word63", absent: "main" },
          { id: "secret", at: "/secretName", as: "objectName" },
          { id: "roles", at: "/roles", as: "word63", each: "/db" },
        ],
        secretNameField: "secret",
        secretNamespaceAt: "/secretNamespace",
        databasesAt: "/databases",
      },
      tlsField: "tls",
      reserves: ["/spec/certificates/serverSecret", "/spec/roles/*/secret/name"],
      reservedSuffixes: ["-ca"],
      reservedNames: ["acme-root-ca"],
    };
  }

  test("a resource discovery of one kind with only its required members is admitted", () => {
    const manifest = withResourceDiscovery({ connection: "resourceConnection", kinds: [plainKind()] });
    const full = withResourceDiscovery({
      connection: "resourceConnection",
      kinds: [fullKind()],
      refusals: [{ id: "user", sentence: "the credential Secret {secret} holds a user other than {user}" }],
    });

    expect<unknown>(validator.validate(manifest)).toEqual({ admitted: true, manifest });
    expect<unknown>(validator.validate(full)).toEqual({ admitted: true, manifest: full });
  });

  test("each required member of a resource kind, left out, is refused at its pointer", () => {
    const at = "/engines/0/resourceDiscovery";
    /** Every required member of the full statement, as the pointer of its owner and its name. */
    const required: [string, string][] = [
      ["", "connection"],
      ["", "kinds"],
      ...["slug", "label", "group", "version", "kind", "plural", "service", "secret"].map(
        (member): [string, string] => ["/kinds/0", member],
      ),
      ["/kinds/0/service", "name"],
      ["/kinds/0/secret", "type"],
      ["/kinds/0/secret", "name"],
      ["/kinds/0/secret", "kept"],
      ["/kinds/0/secret/supplied", "field"],
      ["/kinds/0/secret/supplied", "required"],
      ["/kinds/0/users", "at"],
      ["/kinds/0/users", "name"],
      ["/kinds/0/fields/0", "id"],
      ["/kinds/0/fields/0", "at"],
      ["/kinds/0/fields/0", "as"],
      ["/kinds/0/users/fields/0", "id"],
      ["/kinds/0/users/fields/0", "at"],
      ["/kinds/0/users/fields/0", "as"],
      ["/refusals/0", "id"],
      ["/refusals/0", "sentence"],
    ];
    const refused = required.map(([owner, member]) => {
      const discovery: Json = {
        connection: "resourceConnection",
        kinds: [fullKind()],
        refusals: [{ id: "user", sentence: "the credential Secret {secret} holds a user other than {user}" }],
      };
      const parent = owner
        .split("/")
        .slice(1)
        .reduce((node: Json, segment) => node[segment], discovery);
      delete parent[member];
      const verdict = validator.validate(withResourceDiscovery(discovery));
      return [
        `${owner}/${member}`,
        verdict.admitted
          ? []
          : (verdict.refusals as SchemaRefusal[]).map(({ rule, pointer, key }) => [rule, pointer, key]),
      ];
    });

    expect(refused).toEqual(
      required.map(([owner, member]) => [`${owner}/${member}`, [["missing-key", `${at}${owner}`, member]]]),
    );
  });

  test("a planted optional member that admits null, false or an empty list is found, and one refusing its none by minItems 1, const true or no null branch is not", () => {
    const planted = structuredClone(SCHEMA) as {
      $defs: { engineDeclaration: { properties: Record<string, unknown> } };
    };
    Object.assign(planted.$defs.engineDeclaration.properties, {
      plantedList: { type: "array", items: { type: "string" } },
      plantedNullable: { type: ["string", "null"] },
      plantedNonEmptyList: { type: "array", items: { type: "string" }, minItems: 1 },
      plantedClaim: { type: "boolean", const: true },
    });
    const at = "/$defs/engineDeclaration/properties";

    expect(explicitNoneOptionals(planted)).toEqual(
      [...TRI_STATES, ...STATED_FALSE_CLAIMS, `${at}/plantedList`, `${at}/plantedNullable`].sort(),
    );
  });

  test("an optional member admits no explicit spelling of none, but for the tri-state declaresForeignKeys and the claims stated only as false", () => {
    expect(explicitNoneOptionals(SCHEMA)).toEqual([...TRI_STATES, ...STATED_FALSE_CLAIMS].sort());
  });

  test("a claim whose absence reads true admits false alone, and the closed list of such claims is the table's members that read true", () => {
    const document = SCHEMA as { $id: string };
    const ajv = new Ajv2020({ strict: true, allErrors: true });
    ajv.compile(document);
    const readingTrue = Object.entries(ABSENT_READINGS)
      .filter(([, reading]) => (reading as unknown) === true)
      .flatMap(([member]) => memberNodes(member).map(({ pointer }) => pointer))
      .sort();

    expect(readingTrue).toEqual(STATED_FALSE_CLAIMS);
    for (const pointer of STATED_FALSE_CLAIMS) {
      const fragment = pointer.split("/").map(encodeURIComponent).join("/");
      const validate = ajv.compile({ $ref: `${document.$id}#${fragment}` });
      expect([pointer, [false, true, null].map((value) => validate(value))]).toEqual([pointer, [true, false, false]]);
    }
  });

  test("every member with an absent reading is optional and its shape refuses that reading", () => {
    const document = SCHEMA as { $id: string };
    const ajv = new Ajv2020({ strict: true, allErrors: true });
    ajv.compile(document);
    const verdicts = Object.entries(ABSENT_READINGS).flatMap(([member, reading]) => {
      const nodes = memberNodes(member);
      if (nodes.length === 0) return [[member, "no schema node"]];
      return nodes.map(({ pointer, required }) => {
        const fragment = pointer.split("/").map(encodeURIComponent).join("/");
        const admits = ajv.compile({ $ref: `${document.$id}#${fragment}` })(reading);
        return [member, pointer, required ? "required" : "optional", admits ? "admits its reading" : "refuses it"];
      });
    });

    expect(
      verdicts.filter((verdict) => verdict.length !== 4 || verdict[2] !== "optional" || verdict[3] !== "refuses it"),
    ).toEqual([]);
    expect(verdicts.length).toBeGreaterThanOrEqual(Object.keys(ABSENT_READINGS).length);
  });

  test("every optional member whose shape names a default has that default in the table", () => {
    const shaped = shapedDefaults();
    const table: Readonly<Record<string, unknown>> = ABSENT_READINGS;
    const expected = [...shaped].filter(([member]) => !Object.hasOwn(READ_OTHERWISE, member)).sort();
    const stated = [...shaped]
      .filter(([member]) => Object.hasOwn(table, member))
      .map(([member]) => [member, table[member]])
      .sort();

    expect(stated).toEqual(expected);
    // The closed list names only members whose shape still names a default, and none the table holds.
    expect(Object.keys(READ_OTHERWISE).filter((member) => !shaped.has(member) || Object.hasOwn(table, member))).toEqual(
      [],
    );
    // The walk finds the members #3247 converted to a list of one or more and to a claim that is true or left out.
    expect(shaped.get("engines[].objects.rowActions")).toEqual([]);
    expect(shaped.get("engines[].objects.tablesNeedContainer")).toBe(false);
  });

  test("an engine's connection, SQL writing, editor, object model and icon shapes leave out only the members an engine may state alone", () => {
    const defs = (SCHEMA as { $defs: Record<string, { properties: object; required?: string[] }> }).$defs;
    const optional = (name: string) =>
      Object.keys(defs[name].properties)
        .filter((member) => !(defs[name].required ?? []).includes(member))
        .sort();

    expect(optional("sqlWritingFacts")).toEqual(["forms"]);
    expect(optional("exportFacts")).toEqual(["compositeLiterals", "createTableKey", "declareFromSample"]);
    // An engine whose grammar takes no clause at the head of a select list leaves selectListHeads out, and one with no
    // bare boolean type name leaves its family out (#3247); so does one that adds no query opener or set operator to
    // the shared ones (#3253).
    expect(optional("updateTargetWords")).toEqual(["extraQueryOpeners", "extraSetOperators", "selectListHeads"]);
    // An engine whose result carries the parameters of each integer, timestamp or binary type, or has none, leaves that
    // family out too.
    expect(optional("typeFamilies")).toEqual(["binary", "boolean", "integer", "timestamp"]);
    // An engine whose driver declares no type in a wrapper's spelling leaves the numeric wrapper out (#3253).
    expect(optional("typeVocabulary")).toEqual(["numericWrapper"]);
    // An engine no tag but its id names and one that offers no explain leave the member out (#3252).
    expect(optional("editor")).toEqual([
      "explainFormat",
      "explainFormatAlternatives",
      "fenceAliases",
      "implicitCommit",
      "plan",
      "schemaRefresh",
      "withholdsColumnProfile",
      "withholdsSchemaDiagram",
    ]);
    // An engine whose plan is asked by request, drawn as rows, asked beside no run and never while typing leaves each
    // member out, and a plan states at least one (#3255).
    expect(optional("editorPlan")).toEqual(["background", "liveEstimate", "render", "statement"]);
    expect(optional("editorLanguageFacts")).toEqual(["completionData", "consoleData", "tokenizerData"]);
    // A tokenizer with no word list, comment marker or closing pair, a table with no word list or name list, a typed
    // text that lists no token, text or open state, a lead with no prompt word and a global flag not offered leave the
    // member out (#3252).
    expect(optional("editorTokenizer")).toEqual(["autoClosingPairs", "lineComment", "wordLists"]);
    expect(optional("editorCompletion")).toEqual(["arguments", "commandLine", "nameLists", "positions", "wordLists"]);
    expect(optional("editorCompletionWordList")).toEqual(["detail"]);
    expect(optional("editorCompletionNameList")).toEqual(["detail", "join", "prefix", "suffix"]);
    expect(optional("editorCompletionTyped")).toEqual(["open", "texts", "tokens"]);
    expect(optional("editorCompletionColumns")).toEqual(["detail", "omitTypes", "typeDetails"]);
    expect(optional("editorCompletionCommandLine")).toEqual(["lead"]);
    expect(optional("editorCompletionCommand")).toEqual(["positional"]);
    expect(optional("editorCompletionFlag")).toEqual(["names", "values"]);
    expect(optional("editorCompletionGlobalFlag")).toEqual(["names", "offered", "values"]);
    expect(optional("editorCompletionLead")).toEqual(["prompts"]);
    expect(optional("editorTokenizerState")).toEqual(["lineEnd"]);
    expect(optional("editorTokenizerRule")).toEqual(["pop", "push", "switchTo", "words"]);
    expect(optional("consoleQueryKey")).toEqual(["words"]);
    // A console with no short form or no body comments, and a route that takes no path parameter or no query key, leave
    // the member out (#3253).
    expect(optional("consoleDialect")).toEqual(["bodyComments", "shortForm"]);
    expect(optional("consoleRoute")).toEqual(["params", "query"]);
    // A model with no row action, no container a bare table name needs, no kind group and no extra walked container, and a
    // dialect row that offers no column profile, leave the member out (#3247); so does a model with no masked kind, a
    // kind with no source, columns, source edits, children, attachment, row writes or count listing, and a walk scope
    // with no rule for when no default is marked (#3252).
    expect(optional("objectModel")).toEqual([
      "addressNameList",
      "declaresForeignKeys",
      "keyScan",
      "maskedNameKinds",
      "rowActions",
      "tablesNeedContainer",
    ]);
    expect(optional("objectKind")).toEqual([
      "acceptsRowWrites",
      "acceptsSourceEdits",
      "attachedTo",
      "childKinds",
      "countIsListing",
      "group",
      "hasColumns",
      "servedWhereOpenNames",
      "sourceLanguage",
    ]);
    expect(optional("agentWalkScope")).toEqual(["alsoWalk", "whenNoDefault"]);
    // A dialect row that offers no code generation or count and states no request templates leaves the member out, and
    // an implicit commit with no exception leaves its exceptions out (#3252); so does a row whose history keeps a
    // statement as typed, and one whose result export menu offers the SQL formats (#3253).
    expect(optional("queryDialectRow")).toEqual([
      "generators",
      "historyMask",
      "offersCodeGeneration",
      "offersColumnProfiling",
      "offersCountQuery",
      "requestFunctions",
      "withholdsSqlExport",
    ]);
    expect(optional("implicitCommit")).toEqual(["exceptions"]);
    // An engine that offers no maintenance or agent reading leaves the list out, and a maintenance spec leaves out a
    // placement it does not offer, its title where no card of its own draws it and its description where it has none
    // (#3252).
    expect(optional("facets")).toEqual(["agentReadings", "maintenance", "maintenanceSpecs"]);
    expect(optional("maintenanceSpec")).toEqual(["description", "global", "perEntity", "title"]);
    expect(optional("keyScanShape")).toEqual(["count", "database", "levels"]);
    // A catalog read with no retry, a profile that counts every type and a preview window with no example line leave
    // the member out (#3247), and so does an engine that speaks no statement language, an overlay with no dialect, a
    // dialect that composes no estimating plan, profile or statistics, a catalog read with no schema fold, row mapper
    // or command claim, and statistics with no probe or limit note (#3252).
    expect(optional("agent")).toEqual(["overlay", "statementLanguage"]);
    expect(optional("agentOverlay")).toEqual(["dialect", "planning"]);
    // A dialect that reads no plan leaves its reading out, and a reading weighed by access alone leaves costed out
    // (#3255).
    expect(optional("sqlDialect")).toEqual(["planEstimate", "planReading", "profileComposition", "statistics"]);
    expect(optional("planReading")).toEqual(["costed"]);
    expect(optional("catalogRead")).toEqual(["commandShaped", "declaredSchema", "mapRows", "retry"]);
    expect(optional("statisticsReading")).toEqual(["limitNote", "probe"]);
    expect(optional("profileComposition")).toEqual(["uncountableType"]);
    expect(optional("previewTimeWindow")).toEqual(["examples"]);
    expect(optional("iconCircle")).toEqual(["fill", "stroke"]);
    expect(optional("iconEllipse")).toEqual(["fill", "stroke"]);
    expect(optional("iconRect")).toEqual(["fill", "rx", "stroke"]);
    expect(optional("iconPath")).toEqual(["fill", "stroke"]);
    expect(optional("iconPolyline")).toEqual(["fill", "stroke"]);
    // An engine that declares no field of its own, no seed-only field, no agent credential and no Host URI scheme
    // leaves the member out, and so does one that reads no trust material, has no server level or draws its dialog
    // as Studio does, and one that refuses no field by name, warns about no credential, checks no field in the dialog
    // or takes the host's connect budget (#3252), and one that states none of its connection string's members or whose
    // dialog fills in nothing (#3253).
    expect(optional("connection")).toEqual([
      "agentCredential",
      "billedCompute",
      "connectBudgetMs",
      "connectionString",
      "credentialWarnings",
      "declaredFields",
      "defaults",
      "dialog",
      "fieldRules",
      "hostEndpoint",
      "hostReading",
      "hostUriSchemes",
      "import",
      "readsTrustMaterial",
      "refused",
      "seedOnly",
      "serverLevel",
    ]);
    // A paste that is no catch-all, a URL form whose password travels only in the URL, a text box with no digit
    // keyboard and a dialog with no field condition leave the member out (#3247); so do a connection string with no
    // dialog box, scheme or paste, a paste that names no reader, a URL form that fills no user or database, a scheme
    // that sets no TLS mode, a field whose references are not resolved and a dialog with no label, hint, placeholder,
    // choices, order or absent value, a connection string no seed check reads and a field rule that refuses
    // no blank field or states no format (#3252), and a field rule that checks no length and a connection string that
    // names no local file (#3253).
    expect(optional("connectionStringOffer")).toEqual(["accepted", "dialogOffersUri", "paste", "scheme", "seedCheck"]);
    expect(optional("fieldRule")).toEqual(["charRange", "format", "required"]);
    expect(optional("connectionStringPaste")).toEqual(["catchAll", "claims", "reader", "urlForm"]);
    expect(optional("connectionStringUrlForm")).toEqual(["database", "queryParameter", "user"]);
    expect(optional("connectionStringUrlScheme")).toEqual(["tls"]);
    // A field another value of which still reaches the same server and the same catalog states cosmetic (#3309).
    expect(optional("declaredConnectionField")).toEqual(["cosmetic", "resolvable"]);
    // A text box drawn in the dialog's own font leaves monospace out (#3309).
    expect(optional("declaredTextControl")).toEqual(["monospace", "numeric"]);
    // A declared field drawn with no icon beside its label leaves the icon out (#3185), and one drawn in the open leaves
    // advanced out (#3309).
    expect(optional("declaredFieldDialog")).toEqual(["advanced", "icon"]);
    expect(optional("connectionDialog")).toEqual([
      "absentValues",
      "hints",
      "labels",
      "options",
      "order",
      "placeholders",
      "shownWhen",
    ]);
    // A discovery variant recognised by no image or by no env key, and a host endpoint scheme with no default port, leave
    // the member out (#3252).
    expect(optional("discoveryVariant")).toEqual(["envMatch", "images"]);
    expect(optional("hostEndpointScheme")).toEqual(["defaultPort"]);
    // A container whose command names no password variable, a resource discovery whose function refuses by no reason of
    // its own, and a resource kind, Service, Secret, user list or field that states nothing there leave the member out.
    expect(optional("engineDiscovery")).toEqual(["commandPasswordFlag"]);
    expect(optional("engineResourceDiscovery")).toEqual(["refusals"]);
    expect(optional("resourceKind")).toEqual([
      "fields",
      "reservedNames",
      "reservedSuffixes",
      "reserves",
      "tlsField",
      "users",
    ]);
    expect(optional("resourceService")).toEqual(["nameField"]);
    expect(optional("resourceSecret")).toEqual(["nameNormalized", "others", "ownerLabel", "supplied"]);
    expect(optional("resourceUsers")).toEqual([
      "databasesAt",
      "defaultUser",
      "fields",
      "secretNameField",
      "secretNamespaceAt",
    ]);
    expect(optional("resourceField")).toEqual(["absent", "each"]);
    // An engine that shortens a long name without an error states its identifier byte bound; every other leaves it out.
    // So does one with no auto-increment key or no column constraint, forms that offer no Create Table form, a
    // completion with no quoted qualifier reader, a paging with no unpaged ending and a session paging that takes no
    // offset (#3252).
    expect(optional("createTableForm")).toEqual(["autoIncrement", "columnConstraints", "maxIdentifierBytes"]);
    expect(optional("writingForms")).toEqual(["createTable"]);
    expect(optional("completionReaders")).toEqual(["readQuotedQualifier"]);
    expect(optional("hostPaging")).toEqual(["unpagedEndings"]);
    expect(optional("readQuerySessionPaging")).toEqual(["pagesWithOffset", "rowLimit"]);
    // A policy or MCP claim is left out where its absence reads its restrictive value or a none that adds no request:
    // the agent credential form, the write reach and the agent credential claim stay required (#3252).
    expect(optional("policyClaims")).toEqual([
      "deniedFileAccessRefusal",
      "maskingExemptColumns",
      "readRootsRequired",
      "readsFileAccessPosture",
      "singleWriterFile",
    ]);
    expect(optional("mcpClaims")).toEqual(["exposable", "metadataReadChangesState", "statementRead"]);
    // A write path that names no proof and an engine whose inline editor refuses no column by type leave the member out;
    // the metadata-only operations stay required, since under their none the host holds no read-only answer (#3252).
    expect(optional("writePathAbsent")).toEqual(["proof"]);
    expect(optional("safeguards")).toEqual(["inlineEditRefusedColumns"]);
    // Inside each new member every fact is required.
    for (const name of [
      "autoIncrementKey",
      "schemaRefreshPattern",
      "compositeLiterals",
      "compositeArrayCall",
      "compositeArraySuffix",
      "compositeMapInterleaved",
      "compositeMapPairs",
      "compositeMapArrays",
      "compositeRowPositional",
      "compositeRowNamed",
      "billedComputeAlways",
      "billedComputeNamed",
      "columnDefinitionForm",
      "columnRestatement",
      "columnRestatementFacts",
      "droppedDefaultRemoval",
      "consoleData",
      "consoleRouteParam",
      "editorTokenizerWordList",
      "editorTokenizerWordCase",
      "editorTokenizerPair",
      "editorCompletionDelimiters",
      "editorCompletionEscape",
      "editorCompletionPosition",
      "editorCompletionWordsOffer",
      "editorCompletionNamesOffer",
      "editorCompletionColumnsOffer",
      "editorCompletionTypeDetail",
      "hostEndpointForm",
      "hostReadingForm",
      "hostReadingRule",
      "resourceSuppliedSecret",
      "resourceRefusal",
    ]) {
      expect([name, optional(name)]).toEqual([name, []]);
    }
  });

  test("the statement language data's optional members are the members added to a declared language later", () => {
    const defs = (SCHEMA as { $defs: Record<string, unknown> }).$defs;
    const seen = new Set<string>();
    const optional: string[] = [];
    const walk = (node: unknown, owner: string | null): void => {
      if (Array.isArray(node)) {
        for (const item of node) walk(item, owner);
        return;
      }
      if (node === null || typeof node !== "object") return;
      const object = node as Record<string, unknown>;
      if (typeof object.$ref === "string") {
        const name = object.$ref.slice("#/$defs/".length);
        if (!seen.has(name)) {
          seen.add(name);
          walk(defs[name], name);
        }
      }
      if (owner !== null && object.properties !== undefined && typeof object.properties === "object") {
        const required = Array.isArray(object.required) ? (object.required as string[]) : [];
        for (const member of Object.keys(object.properties as object)) {
          if (!required.includes(member)) optional.push(`${owner}.${member}`);
        }
      }
      for (const [key, value] of Object.entries(object)) {
        if (key !== "$ref") walk(value, owner);
      }
    };
    walk({ $ref: "#/$defs/statementLanguageData" }, null);

    expect(optional.sort()).toEqual([
      "agentCardLeaf.maxLength",
      "agentCuratedReading.refusals",
      "agentLanguageText.dataAnalysis",
      "agentLanguageText.writtenIn",
      // Exactly one of the three, a rule the schema cannot state (mcp-read-past-not-one).
      "agentMcpText.readPast",
      "agentMcpText.readPastByCount",
      "agentMcpText.readPastByCut",
      "agentMcpTool.answersWarnings",
      "agentMcpTool.leastTimeout",
      "agentMcpTool.withholdsDatabase",
      "agentReadingEvidence.heldNotice",
      "agentReadingField.maxLength",
      "agentReadingRefusal.event",
      "agentReadingShortfalls.unavailable",
      "agentReadingShortfalls.uncited",
      "agentReadingWorkflow.planStatement",
      "agentRequestInteger.default",
      "agentRequestObjectForm.reader",
      "agentRequestObjectForm.readerRefusals",
      "agentRequestRefusedNames.contains",
      "agentRequestTextForm.inventoryCheck",
      "agentTextDataAnalysis.planStatement",
      "agentTextGrounding.ungroundedPlanning",
      "agentTextInvestigation.planDeliverable",
      "agentTextPosture.plan",
      "statementConfirmation.decidesAlone",
      "statementConfirmation.function",
      "statementConfirmation.safetyAnalysis",
      "statementLanguageAgent.card",
      "statementLanguageAgent.mcp",
      "statementLanguageAgent.readings",
    ]);
  });

  test("an absent reading under the grammar, the statement language data or the console data is null, false or an empty list", () => {
    // A grant's digest reviews the text of these three segments as an engine states it, so a member's absent reading is
    // part of what the digest means: a reading other than the member's none would move what a reviewed text grants
    // without moving its digest (#3253).
    const pinned = [
      "engines[].sqlText.grammar.",
      "engines[].statementLanguageData",
      "engines[].editor.language.consoleData.",
    ];
    const readings = Object.entries(ABSENT_READINGS).filter(([member]) =>
      pinned.some((prefix) => member.startsWith(prefix)),
    );
    const isNone = (reading: unknown) =>
      reading === null || reading === false || (Array.isArray(reading) && reading.length === 0);

    expect(readings.filter(([, reading]) => !isNone(reading))).toEqual([]);
    // Each of the three segments holds a reading, so the filter reads the table.
    for (const prefix of pinned) expect(readings.some(([member]) => member.startsWith(prefix))).toBe(true);
  });

  test("an absent reading under a grant is null, false or an empty list", () => {
    // A grant member a manifest leaves out is read at its none, the value under which the row grants nothing for it,
    // so no reading of a left-out member grants what no reviewer wrote (#3253).
    const readings = Object.entries(ABSENT_READINGS).filter(([member]) => member.startsWith("engines[].grants."));
    const isNone = (reading: unknown) =>
      reading === null || reading === false || (Array.isArray(reading) && reading.length === 0);

    expect(readings.filter(([, reading]) => !isNone(reading))).toEqual([]);
    expect(readings.map(([member]) => member).sort()).toEqual(
      [
        "singleWriterFile",
        "maskingExemptColumns",
        "exposable",
        "statementRead",
        "hostPathFields",
        "agentCredential",
        "statementLanguage",
        "agentReadings",
        "catalogReadCommandShaped",
        "servesOneSession",
        "agentExecution",
        "confirmExemptForms",
        "decidesAlone",
        "languageSha256",
        "connectionFieldClasses",
        "metadataEndpoint",
      ]
        .map((member) => `engines[].grants.grants.${member}`)
        .sort(),
    );
  });

  test("the manifest schema names no engine id: every editor name is a form, and no enum value is an engine id", () => {
    const defs = (SCHEMA as { $defs: Record<string, Record<string, unknown>> }).$defs;
    const names = ["explainFormat", "queryDialect", "queryLanguage", "monacoLanguageId", "formatterLanguage"];
    const forms = names.map((name) => [name, typeof defs[name]?.pattern, defs[name]?.enum]);
    const ids = engineIds();
    const naming = enumValues(SCHEMA, "", []).filter(([, value]) => typeof value === "string" && ids.has(value));

    expect(ids.size).toBeGreaterThan(40);
    expect(forms).toEqual(names.map((name) => [name, "string", undefined]));
    expect(naming).toEqual([]);
  });
});
