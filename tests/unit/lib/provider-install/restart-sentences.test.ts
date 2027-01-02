/** What a new container does to generated sign-in secrets (src/lib/provider-install/restart-sentences.ts). */
import { expect, test } from "bun:test";
import { caseSentence, generatedSecrets } from "@/lib/provider-install/restart-sentences";

test("names the secrets the first start generated, and says nothing where none was or where they stay", () => {
  const both = { jwtSecret: "bootstrap-file", adminPassword: "bootstrap-file" } as const;
  const sentence =
    "JWT_SECRET and ADMIN_PASSWORD were generated at first boot and the data directory is ephemeral: a new container signs every user out and generates a new admin password.";
  expect(generatedSecrets(both, "ephemeral")).toBe(sentence);
  expect(
    caseSentence({
      case: "auth-secrets-generated",
      secrets: ["jwtSecret", "adminPassword"],
      dataPersistence: "ephemeral",
    }),
  ).toBe(sentence);
  expect(generatedSecrets({ jwtSecret: "environment", adminPassword: "bootstrap-file" }, "undeclared")).toBe(
    "ADMIN_PASSWORD was generated at first boot and the data directory is not declared persistent (LIBREDB_DATA_PERSISTENCE is unset): a new container generates a new admin password.",
  );
  expect(generatedSecrets(both, "persistent")).toBeNull();
  expect(generatedSecrets({ jwtSecret: "environment", adminPassword: "absent" }, "undeclared")).toBeNull();
});
