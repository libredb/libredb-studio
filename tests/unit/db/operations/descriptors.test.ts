import { describe, test, expect } from "bun:test";
import { randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";
import path from "node:path";
import type { ComposedStatementLanguageData } from "@libredb/provider-sdk/manifest";
import { composeDeclaredAdmission, declaredLanguageReadDescriptor } from "@/lib/db/operations/declared-language-read";
import { acmereadText, composedTextOf } from "../../../helpers/declared-agent-language";
import { enginesNamedIn } from "../../../helpers/published-engines";
import { OperationRegistry } from "@/lib/db/operations/registry";
import {
  createCanonicalOperationRegistry,
  dbOperationsReadDescriptor,
  dbSchemaReadDescriptor,
  isStatementReadOperation,
  sqlExplainAnalyzeDescriptor,
  sqlExplainEstimateDescriptor,
  sqlQueryReadDescriptor,
  sqlTableProfileDescriptor,
} from "@/lib/db/operations/descriptors";

/** Studio's statement language modules, one directory each beside the engine overlays' directory. */
const LANGUAGES = path.resolve(import.meta.dir, "../../../../src/lib/agent/languages");

/** The one admission of `data`'s request form, which names no package reader. */
function admissionOf(data: ComposedStatementLanguageData) {
  const form = data.agent?.request;
  if (form === undefined) throw new Error("the planted data states no agent part");
  return composeDeclaredAdmission(form, null);
}

/** The read descriptor of `data`, admitted by its own form. */
const readDescriptorOf = (data: ComposedStatementLanguageData) =>
  declaredLanguageReadDescriptor(data, admissionOf(data));

/**
 * Statement language data named `acmeread` whose agent part admits `{"read": "topics"}` alone, by a generated sentence,
 * and states the crafted text, as the server catalog composes it.
 */
function acmereadData(): ComposedStatementLanguageData {
  const refusal = (code: string) => ({ code, sentence: `Refused (${code}): ${randomUUID()}.` });
  return {
    name: "acmeread",
    confirmation: {
      operations: [],
      reader: "names-no-operation",
      decidesAlone: true,
      safetyAnalysis: false,
      maxTextBytes: null,
    },
    agent: {
      request: {
        kind: "json-object",
        maxCharacters: 64,
        refusals: {
          tooLong: refusal("too-long"),
          empty: refusal("empty"),
          notAnObject: refusal("not-an-object"),
          repeatedKey: refusal("repeated-key"),
          unknownKey: refusal("unknown-key"),
        },
        keys: ["read"],
        selector: { key: "read", refusal: refusal("not-a-read") },
        common: [],
        reads: [{ value: "topics", refuses: [], checks: [] }],
      },
      text: composedTextOf(acmereadText()),
      mcp: null,
    },
  };
}

/**
 * The descriptors whose input IS a statement. Kept apart from the registry's full
 * set since the curated operational read joined it: that descriptor takes no `sql`
 * key at all, which is the point of it, so the statement-contract assertions below
 * are not true of it and must not be made to be.
 */
const sqlDescriptors = [
  sqlQueryReadDescriptor,
  sqlExplainEstimateDescriptor,
  sqlExplainAnalyzeDescriptor,
  sqlTableProfileDescriptor,
];

const canonicalDescriptors = [...sqlDescriptors, dbOperationsReadDescriptor, dbSchemaReadDescriptor];

describe("canonical operation registry", () => {
  test("registers exactly the canonical descriptors: no write, DDL, or admin operation exists", () => {
    // Every id below is a read, each for the reason its docblock states; the exact-array equality is the one place a
    // descriptor, a write, DDL or admin one included, can be added without somebody noticing. The statement reads are
    // one per statement language module Studio holds, a directory under src/lib/agent/languages/, read from the tree.
    const registry = createCanonicalOperationRegistry();
    const languageReads = readdirSync(LANGUAGES, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && entry.name !== "engines")
      .map(({ name }) => `${name}.query.read`);
    expect(languageReads.length).toBeGreaterThan(0);
    expect([...registry.registeredIds()].sort()).toEqual(
      [
        "db.operations.read",
        "db.schema.read",
        "sql.explain.analyze",
        "sql.explain.estimate",
        "sql.table.profile",
        ...languageReads,
      ].sort(),
    );
  });

  test("the provider schema read is R0 metadata, and takes no input at all", () => {
    // R0 for the same reason the curated reading is: an R1 descriptor must NAME the
    // mechanism bounding it, and a provider call has no statement for a read-only
    // transaction to bound. What bounds this one is that its input is
    // EMPTY — there is no selector to widen and nothing a model wrote reaches an
    // engine.
    expect(dbSchemaReadDescriptor).toMatchObject({
      id: "db.schema.read",
      riskClass: 0,
      accessLevel: "metadata-read",
      requiresApproval: false,
      supportsDryRun: false,
      requiredCapabilities: [],
    });
    expect(dbSchemaReadDescriptor.verification).toBeUndefined();
    // Heavy, not light, unlike the curated reading it is modelled on: this call is
    // N+1 round trips on most engines and samples documents on two of them.
    expect(dbSchemaReadDescriptor.resourceCost).toBe("heavy");
    // The empty object is the ONLY accepted input: `getSchema()` takes no argument, so
    // anything else is a caller that thinks it can narrow a reading it cannot.
    expect(dbSchemaReadDescriptor.inputSchema.safeParse({}).success).toBe(true);
    expect(dbSchemaReadDescriptor.inputSchema.safeParse({ sql: "SELECT 1" }).success).toBe(false);
    expect(dbSchemaReadDescriptor.inputSchema.safeParse({ kind: "sessions" }).success).toBe(false);
    expect(dbSchemaReadDescriptor.inputSchema.safeParse({ schema: "public" }).success).toBe(false);
  });

  test("the curated operational read is R0 metadata, and takes no statement at all", () => {
    // R0 rather than R1, and that is a claim about what bounds it rather than a way
    // around the verification marker: an R1 descriptor must NAME the mechanism
    // bounding it, and a curated provider call has none: there is no
    // statement for a read-only transaction to bound. What bounds it is the shape of
    // the input, which carries a kind out of a closed enum and nothing a model wrote.
    expect(dbOperationsReadDescriptor).toMatchObject({
      id: "db.operations.read",
      riskClass: 0,
      accessLevel: "metadata-read",
      requiresApproval: false,
      supportsDryRun: false,
    });
    expect(dbOperationsReadDescriptor.verification).toBeUndefined();
    // The structural difference from every other descriptor: no `sql` field exists,
    // so a statement cannot be smuggled through this operation at all.
    expect(dbOperationsReadDescriptor.inputSchema.safeParse({ sql: "SELECT 1" }).success).toBe(false);
    expect(dbOperationsReadDescriptor.inputSchema.safeParse({ kind: "sessions", sql: "SELECT 1" }).success).toBe(false);
    expect(dbOperationsReadDescriptor.inputSchema.safeParse({ kind: "sessions", limit: 25 }).success).toBe(true);
    // `kind` is required: unlike `inspect_schema`'s selector there is no historical
    // meaning for its absence, so a missing one is refused rather than defaulted.
    expect(dbOperationsReadDescriptor.inputSchema.safeParse({}).success).toBe(false);
    expect(dbOperationsReadDescriptor.inputSchema.safeParse({ kind: "tablespaces" }).success).toBe(false);
  });

  test("profiling is a bounded DATA read that needs no approval, and is separately auditable", () => {
    expect(sqlTableProfileDescriptor).toMatchObject({
      id: "sql.table.profile",
      riskClass: 1,
      accessLevel: "data-read",
      requiresApproval: false,
      resourceCost: "heavy",
      supportsDryRun: false,
    });
    // R1 is registrable only with a substantive verification marker naming its
    // boundary; the registry refuses a blank one.
    expect(sqlTableProfileDescriptor.verification?.boundary).toContain("read-only transaction");
    expect(sqlTableProfileDescriptor.verification?.reviewedBy).toContain("#330");
  });

  test("resolves every canonical id to its descriptor", () => {
    const registry = createCanonicalOperationRegistry();
    for (const descriptor of canonicalDescriptors) {
      const resolution = registry.resolve(descriptor.id);
      expect(resolution.kind).toBe("resolved");
      if (resolution.kind === "resolved") expect(resolution.descriptor.id).toBe(descriptor.id);
    }
  });

  test("denies unregistered operations with a reason code", () => {
    const registry = createCanonicalOperationRegistry();
    const resolution = registry.resolve("sql.query.write");
    expect(resolution).toEqual({ kind: "denied", reasonCode: "UNKNOWN_OPERATION", requestedId: "sql.query.write" });
  });
});

describe("sql.query.read", () => {
  test("is a verified bounded read: risk class 1 with a substantive verification marker", () => {
    expect(sqlQueryReadDescriptor.id).toBe("sql.query.read");
    expect(sqlQueryReadDescriptor.riskClass).toBe(1);
    expect(sqlQueryReadDescriptor.accessLevel).toBe("data-read");
    expect(sqlQueryReadDescriptor.resourceCost).toBe("heavy");
    expect(sqlQueryReadDescriptor.supportsDryRun).toBe(false);
    expect(sqlQueryReadDescriptor.requiresApproval).toBe(false);
    expect(sqlQueryReadDescriptor.verification?.reviewedBy.trim().length).toBeGreaterThan(0);
    expect(sqlQueryReadDescriptor.verification?.boundary).toContain("not a parser");
    expect(sqlQueryReadDescriptor.verification?.boundary).toContain("read-only transaction");
    expect(sqlQueryReadDescriptor.verification?.boundary).toContain("read-only open");
    // The marker must state what each control actually covers. An earlier
    // version claimed a read-only open of the target alone was the boundary,
    // which was false for writes to OTHER files, and the assertions above were
    // satisfied by that false wording too.
    expect(sqlQueryReadDescriptor.verification?.boundary).toContain("before every statement");
    expect(sqlQueryReadDescriptor.verification?.boundary).toContain("other files");
    // The same correction for a read-only transaction: it forbids changing the
    // database, not reaching server files or running programs, so the
    // least-privilege credential is part of the boundary and the marker has to
    // say so. Each engine's package states its own controls and measurements.
    expect(sqlQueryReadDescriptor.verification?.boundary).toContain("least-privilege credential verified at open");
    expect(sqlQueryReadDescriptor.verification?.boundary).toContain("program execution");
  });
});

describe("the statement-read operations", () => {
  test("are exactly the reads a model writes a statement for, one per language", () => {
    // A profile is a data read too, but its statement is the server's, and a plan's
    // statement is described rather than run: neither is one, or `present_answer`
    // would accept what it refuses on SQL today.
    const ids = createCanonicalOperationRegistry().registeredIds();
    expect(ids.filter(isStatementReadOperation).sort()).toEqual(["sql.query.read"]);
    expect(isStatementReadOperation("sql.explain.estimate")).toBe(false);
    expect(isStatementReadOperation("sql.table.profile")).toBe(false);
  });

  test("an unknown id is not one", () => {
    expect(isStatementReadOperation("nope.read")).toBe(false);
  });
});

describe("plan inspection vs plan execution", () => {
  test("are distinct descriptors aligned with the explain seam's estimate/analyze modes", () => {
    expect(sqlExplainEstimateDescriptor.id).toBe("sql.explain.estimate");
    expect(sqlExplainAnalyzeDescriptor.id).toBe("sql.explain.analyze");
    expect(sqlExplainEstimateDescriptor.id).not.toBe(sqlExplainAnalyzeDescriptor.id);
  });

  test("plan inspection is metadata-only risk class 0 and needs no approval", () => {
    expect(sqlExplainEstimateDescriptor.riskClass).toBe(0);
    expect(sqlExplainEstimateDescriptor.accessLevel).toBe("metadata-read");
    expect(sqlExplainEstimateDescriptor.requiresApproval).toBe(false);
    // No capability at all, and its docblock argues why: `supportsExplain` is the
    // EDITOR's flag, the agent composes its own estimating form per dialect, and
    // requiring the editor's flag denied `inspect_plan` on SQL Server (an engine with
    // a verified agent plan and no editor Explain), so the workflow that needs a plan
    // could not complete there. The executing variant below still declares it.
    expect(sqlExplainEstimateDescriptor.requiredCapabilities).toEqual([]);
    expect(sqlExplainAnalyzeDescriptor.requiredCapabilities).toContain("supportsExplain");
  });

  test("plan execution is default-denied: verified risk class 1 that always requires approval", () => {
    expect(sqlExplainAnalyzeDescriptor.riskClass).toBe(1);
    expect(sqlExplainAnalyzeDescriptor.accessLevel).toBe("data-read");
    expect(sqlExplainAnalyzeDescriptor.requiresApproval).toBe(true);
    expect(sqlExplainAnalyzeDescriptor.requiredCapabilities).toContain("supportsExplain");
    expect(sqlExplainAnalyzeDescriptor.verification?.boundary.trim().length).toBeGreaterThan(0);
  });
});

describe("canonical input schemas", () => {
  test("accept exactly one non-empty SQL statement string", () => {
    for (const descriptor of sqlDescriptors) {
      expect(descriptor.inputSchema.safeParse({ sql: "SELECT 1" }).success).toBe(true);
    }
  });

  test("reject missing, empty, or non-string sql and any unknown key (fail closed)", () => {
    const hostileInputs = [
      {},
      { sql: "" },
      { sql: 1 },
      { sql: "SELECT 1", extra: true },
      "SELECT 1",
      null,
      undefined,
      [],
    ];
    for (const descriptor of sqlDescriptors) {
      for (const input of hostileInputs) {
        expect(descriptor.inputSchema.safeParse(input).success).toBe(false);
      }
    }
  });
});

describe("the R1 boundary contract", () => {
  // R1 admits the engine's own read-only mechanism, or, where the engine has none,
  // a Studio-enforced allowlist on the final request plus the identity's own
  // authorization. Never a parser: a later descriptor that names one fails here.
  test("every R1 descriptor names its boundary, and none names the parser as it", () => {
    for (const id of ["sql.query.read", "sql.explain.analyze", "sql.table.profile"]) {
      const resolution = createCanonicalOperationRegistry().resolve(id);
      if (resolution.kind !== "resolved") throw new Error(`expected ${id} resolved, got ${resolution.kind}`);
      const { descriptor } = resolution;
      if (descriptor.riskClass !== 1) throw new Error(`expected ${id} at R1, got R${descriptor.riskClass}`);
      const boundary = descriptor.verification.boundary;
      expect(boundary.trim().length).toBeGreaterThan(0);
      expect(boundary).not.toMatch(/\bparser (is|bounds)\b/i);
      // The core operations serve every engine, so their boundary names none; an engine's own controls are its
      // package's to state.
      expect(enginesNamedIn(boundary)).toEqual([]);
    }
    const declared = readDescriptorOf(acmereadData());
    if (declared.riskClass !== 1) throw new Error(`expected ${declared.id} at R1, got R${declared.riskClass}`);
    expect(declared.verification.boundary.trim().length).toBeGreaterThan(0);
    expect(declared.verification.boundary).not.toMatch(/\bparser (is|bounds)\b/i);
  });
});

describe("a data-declared language's read operation", () => {
  test("a data-declared language's read operation keeps the id <language>.query.read", () => {
    const data = acmereadData();
    const descriptor = readDescriptorOf(data);

    expect(descriptor).toMatchObject({
      id: "acmeread.query.read",
      riskClass: 1,
      accessLevel: "data-read",
      requiredCapabilities: [],
      resourceCost: "heavy",
      supportsDryRun: false,
      requiresApproval: false,
      modelStatement: true,
    });
    if (descriptor.riskClass !== 1) throw new Error("expected an R1 descriptor");
    expect(descriptor.verification.reviewedBy).toContain("#2585");
    expect(descriptor.verification.verifiedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(descriptor.verification.boundary).toContain("its own reader");
    expect(descriptor.verification.boundary).not.toContain("acmeread");

    const registry = new OperationRegistry();
    registry.register(descriptor);
    const resolution = registry.resolve("acmeread.query.read");
    if (resolution.kind !== "resolved")
      throw new Error(`expected acmeread.query.read resolved, got ${resolution.kind}`);
    expect(resolution.descriptor.id).toBe("acmeread.query.read");

    const { inputSchema } = descriptor;
    expect(inputSchema.safeParse({ statement: '{"read": "topics"}' }).success).toBe(true);
    const refused = inputSchema.safeParse({ statement: '{"read": "brokers"}' });
    expect(refused.success).toBe(false);
    const form = data.agent?.request;
    const notARead = form?.kind === "json-object" ? form.selector?.refusal.sentence : undefined;
    if (notARead === undefined) throw new Error("expected acmeread's selector refusal");
    expect(refused.error?.issues.map(({ path, message }) => ({ path, message }))).toEqual([
      { path: ["statement"], message: notARead },
    ]);
    expect(refused.error?.issues.map(({ message }) => message).join(" ")).not.toContain("brokers");
    for (const input of [
      { statement: '{"read": "topics"}', sql: "SELECT 1" },
      { statement: "" },
      { statement: `{"read": "topics"}${" ".repeat(64)}` },
      { sql: '{"read": "topics"}' },
    ]) {
      expect(inputSchema.safeParse(input).success).toBe(false);
    }

    // The canonical registry is unchanged: a declared language's read is registered by the composer that reads it.
    expect(createCanonicalOperationRegistry().resolve("acmeread.query.read").kind).toBe("denied");
  });

  test("language data that sends agent mode no statement has no read operation, and the builder says which", () => {
    expect(() =>
      declaredLanguageReadDescriptor({ ...acmereadData(), agent: null }, admissionOf(acmereadData())),
    ).toThrow("The statement language acmeread states no agent part, so agent mode sends it no statement to read.");
  });
});
