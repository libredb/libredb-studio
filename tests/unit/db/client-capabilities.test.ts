import { describe, expect, test } from "bun:test";
import { legacyEngineGrants } from "@/lib/db/claim-grants";
import { clientCapabilities } from "@/lib/db/client-capabilities";
import { UnknownProviderError } from "@/lib/db/errors";
import { unknownTypeSentence } from "@/lib/db/type-id";
import type { ProviderCapabilities } from "@/lib/db/types";
import type { DatabaseType } from "@/lib/types";
import { withCatalog } from "../../helpers/package-catalog";
import {
  PLANTED_CAPABILITY_ENGINES,
  PLANTED_MASKING_EXEMPTION,
  plantedCapabilitiesCatalog,
} from "../../helpers/package-engine-capabilities";

/** The planted package engine whose register row grants `PLANTED_MASKING_EXEMPTION`. */
const MASKED = PLANTED_CAPABILITY_ENGINES.masked as DatabaseType;

/** Capabilities with members other than the exemption, so a test can see every one of them kept. */
const DECLARED = Object.freeze({
  defaultPort: 5432,
  queryLanguage: "sql",
  supportsInlineRowEdit: true,
}) as unknown as ProviderCapabilities;

const WIDE_REASON = "Every column of this engine is said to carry no personal data.";

/** `DECLARED` with `exemption` as the provider's own `maskingExemptColumns`, frozen as a provider constant may be. */
function declaring(exemption: ProviderCapabilities["maskingExemptColumns"]): ProviderCapabilities {
  return Object.freeze({ ...DECLARED, maskingExemptColumns: exemption });
}

describe("clientCapabilities", () => {
  test("answers no masking exemption where Studio's grant holds none, whatever the provider declares", () => {
    expect(legacyEngineGrants("postgres").maskingExemptColumns).toBeNull();

    const answered = clientCapabilities("postgres", declaring({ column: ".*", reason: WIDE_REASON }));

    expect(Object.hasOwn(answered, "maskingExemptColumns")).toBe(false);
    expect(answered).toEqual(DECLARED);
  });

  test("answers Studio's grant of the masking exemption where the provider declares none or another", async () => {
    await withCatalog(plantedCapabilitiesCatalog(), () => {
      expect(clientCapabilities(MASKED, DECLARED).maskingExemptColumns).toEqual(PLANTED_MASKING_EXEMPTION);
      expect(clientCapabilities(MASKED, declaring({ column: ".*", reason: WIDE_REASON })).maskingExemptColumns).toEqual(
        PLANTED_MASKING_EXEMPTION,
      );
    });
  });

  test("keeps every other capability as the provider declared it and leaves the provider's object as it was", async () => {
    const provider = declaring({ column: ".*", reason: WIDE_REASON });
    const before = { ...provider };

    const answered = await withCatalog(plantedCapabilitiesCatalog(), () => clientCapabilities(MASKED, provider));

    expect(answered).not.toBe(provider);
    expect(answered).toEqual({ ...DECLARED, maskingExemptColumns: { ...PLANTED_MASKING_EXEMPTION } });
    expect(provider).toEqual(before);
    expect(Object.isFrozen(provider)).toBe(true);
  });

  test("refuses a type that names no provider, by name", () => {
    let thrown: unknown;
    try {
      clientCapabilities("not-a-type" as DatabaseType, DECLARED);
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(UnknownProviderError);
    expect((thrown as Error).message).toBe(unknownTypeSentence("not-a-type"));
  });
});
