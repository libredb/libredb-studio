/**
 * RabbitMQ's own credential warning row: the describe "the rabbitmq row" of the shared test
 * tests/unit/lib/db/credential-warnings.test.ts, moved here with its titles, describe path, inputs and assertions kept,
 * and the `warningsOf` helper copied; the rotated password the second title tries is generated at run time.
 * The rules over every declared pair (`credentialWarningFor` and `readOnlySeedRefusal` in
 * src/lib/db/credential-warnings.ts) stay held in that file, on its `SYNTHETIC_PAIR` cases. RabbitMQ's switch ports or
 * removes tests/unit/db/rabbitmq/ whole and names each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  CREDENTIAL_WARNINGS,
  type CredentialWarning,
  credentialWarningFor,
  readOnlySeedRefusal,
} from "@/lib/db/credential-warnings";
import type { DatabaseType } from "@/lib/types";

/** Engine `type`'s row of the shared record, or none: the warnings its catalog entry holds for a bundled engine. */
const warningsOf = (type: DatabaseType): readonly CredentialWarning[] => CREDENTIAL_WARNINGS[type] ?? [];

/**
 * The RabbitMQ row: the official image's guest account is an administrator it accepts from any host, so the pair
 * warns in the dialog and refuses a read-only seed.
 */
describe("the rabbitmq row", () => {
  const GUEST_SENTENCE =
    "Credential warning: guest/guest is RabbitMQ's default administrator, which the official Docker image accepts from any host; create a user for Studio (studio-reader) instead.";

  test("the guest pair warns with its framed sentence and refuses a read-only seed", () => {
    expect(credentialWarningFor(warningsOf("rabbitmq"), { user: "guest", password: "guest" })).toBe(GUEST_SENTENCE);
    expect(readOnlySeedRefusal("rabbitmq", { user: "guest", password: "guest" })).toBe(GUEST_SENTENCE);
  });

  test("the guest user with another password, and the recommended user, do not warn", () => {
    expect(credentialWarningFor(warningsOf("rabbitmq"), { user: "guest", password: randomUUID() })).toBeUndefined();
    expect(credentialWarningFor(warningsOf("rabbitmq"), { user: "studio-reader", password: "guest" })).toBeUndefined();
    expect(readOnlySeedRefusal("rabbitmq", { user: "studio-reader", password: "" })).toBeUndefined();
  });
});
