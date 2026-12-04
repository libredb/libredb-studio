/**
 * The server-identity gate: the server's own identity only for a server-written connection (managed, and not a
 * seed-file row read in literal mode, as the open's policy states them), and only when the opt-in is exactly "true".
 * Neutral rules: not the package's own gate. Studio's own gate tests (tests/unit/db/auth/server-identity-gate.test.ts
 * at 99045ca7a), their titles kept, over the open's policy flags in place of Studio's record.
 */
import { describe, expect, test } from "bun:test";
import { DatabaseConfigError } from "../../src/errors";
import { admitServerIdentity, isServerWritten, type ServerIdentityGate } from "../../src/server-identity-gate";
import { fakeIo } from "../helpers/auth-fakes";

const GATE: ServerIdentityGate = Object.freeze({
  optIn: "SAMPLE_SERVER_CREDENTIALS",
  unmanaged: "Paste a credential: the server's own identity is for managed connections",
  withoutOptIn: "Set SAMPLE_SERVER_CREDENTIALS=true to let this connection use the server's own identity",
  literalSeedFile: "Paste a credential: the server's own identity is not used for a seed file read in literal mode",
});

describe("isServerWritten", () => {
  test("is true only for managed exactly true without the literal-mode marker", () => {
    expect(isServerWritten({ managed: true, literalSeedFile: false })).toBe(true);
    expect(isServerWritten({ managed: true, literalSeedFile: true })).toBe(false);
    expect(isServerWritten({ managed: false, literalSeedFile: false })).toBe(false);
    expect(isServerWritten({ managed: false, literalSeedFile: true })).toBe(false);
  });
});

function refusal(run: () => unknown): DatabaseConfigError {
  try {
    run();
  } catch (error) {
    if (error instanceof DatabaseConfigError) return error;
    throw error;
  }
  throw new Error("expected a DatabaseConfigError");
}

describe("admitServerIdentity", () => {
  test("admits a managed connection whose opt-in is exactly true, reading only the opt-in", () => {
    const io = fakeIo({ env: { SAMPLE_SERVER_CREDENTIALS: "true", OTHER_SERVER_CREDENTIALS: "true" } });
    expect(() => admitServerIdentity(GATE, { managed: true, literalSeedFile: false }, io.env)).not.toThrow();
    expect(io.envReads).toEqual(["SAMPLE_SERVER_CREDENTIALS"]);
  });

  test("refuses a connection whose managed flag is not exactly true, before reading anything", () => {
    const io = fakeIo({ env: { SAMPLE_SERVER_CREDENTIALS: "true" } });
    const error = refusal(() => admitServerIdentity(GATE, { managed: false, literalSeedFile: false }, io.env));
    expect(error.message).toBe(GATE.unmanaged);
    expect(error.kind).toBe("config");
    expect(io.envReads).toEqual([]);
  });

  test("refuses a seed-file row read in literal mode with its own sentence, before reading anything", () => {
    const io = fakeIo({ env: { SAMPLE_SERVER_CREDENTIALS: "true" } });
    const error = refusal(() => admitServerIdentity(GATE, { managed: true, literalSeedFile: true }, io.env));
    expect(error.message).toBe(GATE.literalSeedFile);
    expect(io.envReads).toEqual([]);
  });

  test("refuses a connection that is not managed with the unmanaged sentence, marker or not", () => {
    for (const literalSeedFile of [false, true]) {
      const error = refusal(() => admitServerIdentity(GATE, { managed: false, literalSeedFile }, {}));
      expect(error.message).toBe(GATE.unmanaged);
    }
  });

  test("refuses a managed connection whose opt-in is unset or any spelling but exactly true", () => {
    for (const value of [undefined, "", "TRUE", "True", "1", " true", "true ", "yes", "false"]) {
      const io = fakeIo({ env: value === undefined ? {} : { SAMPLE_SERVER_CREDENTIALS: value } });
      const error = refusal(() => admitServerIdentity(GATE, { managed: true, literalSeedFile: false }, io.env));
      expect(error.message).toBe(GATE.withoutOptIn);
    }
  });
});
