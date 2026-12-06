/**
 * The descriptor of a curated reading a statement language declares as data (src/lib/db/operations/declared-reading.ts):
 * Studio's fixed facts of every declared reading with the reading's own cost and the input composed from its stated
 * fields, which refuses exactly the values the SDK's request check refuses (`checkAgentReadingRequest`), so a model's
 * call is refused before the policy pipeline or the package is reached.
 *
 * Read on the planted reading of tests/helpers/declared-agent-language.ts. Every invisible character is written as an
 * escape; no value here is a credential.
 */
import { describe, expect, test } from "bun:test";
import { AGENT_DNS_LABEL_PATTERN, checkAgentReadingRequest } from "@libredb/provider-sdk/calls";
import { composeDeclaredAdmission } from "@/lib/db/operations/declared-language-read";
import { declaredReadingDescriptor, declaredReadingInput } from "@/lib/db/operations/declared-reading";
import { acmereadData, acmereadReading } from "../../../helpers/declared-agent-language";

const READING = acmereadReading("acmedescribed");

/** The planted language's one admission: its declared form, which names no reader. */
const ADMISSION = composeDeclaredAdmission(
  (acmereadData("acmedescribed").agent as NonNullable<ReturnType<typeof acmereadData>["agent"]>).request,
  null,
);

describe("a declared reading's descriptor", () => {
  test("a declared reading's descriptor is Studio's fixed facts with the reading's cost and composed input", () => {
    const descriptor = declaredReadingDescriptor("acmedescribed", READING, ADMISSION);
    expect(descriptor).toMatchObject({
      id: "acmedescribed.sample.read",
      riskClass: 1,
      accessLevel: "data-read",
      requiredCapabilities: [],
      resourceCost: "heavy",
      supportsDryRun: false,
      requiresApproval: false,
    });
    // No statement the model writes: the read is the package's, so it is never a statement read.
    expect(descriptor.modelStatement).toBeUndefined();
    // One verification marker for every declared reading, whatever the language or the reading.
    const light = declaredReadingDescriptor("acmeother", { ...acmereadReading("acmeother"), cost: "light" }, ADMISSION);
    expect(light.resourceCost).toBe("light");
    expect(light.verification).toBe(descriptor.verification);
    expect(descriptor.verification?.boundary.length).toBeGreaterThan(0);
    // The descriptor and the tool read one schema per reading object and admission.
    expect(descriptor.inputSchema).toBe(declaredReadingInput(READING, ADMISSION));
    expect(declaredReadingInput(READING, ADMISSION)).toBe(declaredReadingInput(READING, ADMISSION));
    // The label field's rule is the SDK's own pattern.
    expect(new RegExp(AGENT_DNS_LABEL_PATTERN).test("w1")).toBe(true);
  });

  test("the composed input refuses exactly what the SDK's request check refuses", () => {
    const inputs: readonly (readonly [string, unknown])[] = [
      ["a label alone", { space: "w1" }],
      ["a label and a filter", { space: "w1", filter: "Mixed Case" }],
      ["the longest filter", { space: "w1", filter: "x".repeat(256) }],
      ["the longest label", { space: `a${"b".repeat(61)}c` }],
      ["an unstated key", { space: "w1", other: "x" }],
      ["no label", { filter: "x" }],
      ["an upper-case label", { space: "Bad_Label" }],
      ["a label with a trailing hyphen", { space: "w1-" }],
      ["a label past 63", { space: "a".repeat(64) }],
      ["a blank filter", { space: "w1", filter: "   " }],
      ["an empty filter", { space: "w1", filter: "" }],
      ["a filter past 256", { space: "w1", filter: "x".repeat(257) }],
      ["a filter holding a bidi override", { space: "w1", filter: "a\u202eb" }],
      ["a filter holding a line separator", { space: "w1", filter: "a\u2028b" }],
      ["a filter holding a control character", { space: "w1", filter: "a\u0007b" }],
      ["a number for the label", { space: 7 }],
      ["no object", "w1"],
      ["null", null],
    ];
    const schema = declaredReadingInput(READING, ADMISSION);
    for (const [label, input] of inputs) {
      const admitted = schema.safeParse(input).success;
      const refusals = checkAgentReadingRequest([READING], {
        reading: READING.id,
        input: input as Record<string, string>,
        maxRows: 1,
        maxBytes: 1,
      });
      expect({ label, admitted }).toEqual({ label, admitted: refusals.length === 0 });
    }
  });

  test("a refusal names the field and never the value it was written", () => {
    const value = "a\u202eSECRETLIKE";
    const parsed = declaredReadingInput(READING, ADMISSION).safeParse({ space: "w1", filter: value });
    if (parsed.success) throw new Error("the filter was admitted");
    const issues = parsed.error.issues;
    expect(issues.map((issue) => issue.path)).toEqual([["filter"]]);
    expect(JSON.stringify(issues)).not.toContain("SECRETLIKE");
  });
});
