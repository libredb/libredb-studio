/**
 * The two operator switches the package reads, KUBERNETES_ALLOW_INSECURE_TLS and KUBERNETES_ALLOW_LOOPBACK_PLAINTEXT:
 * declared in the manifest's `runtime.env`, read through the open's declared environment (`ctx.env`) at every read and
 * never from the process's environment, off unless set to an on spelling, and any value that is neither refused by
 * name. The names are the ones the legacy provider read and the npx and desktop launchers set (Studio's
 * bin/lib/launcher-utils.mjs `LOOPBACK_PLAINTEXT_FLAG`, held to the same text by Studio's own test).
 */
import { afterEach, describe, expect, test } from "bun:test";
import { UndeclaredEnvironmentError } from "@libredb/provider-sdk/calls";
import manifest from "../../libredb-provider.json" with { type: "json" };
import {
  KUBERNETES_ALLOW_INSECURE_TLS,
  KUBERNETES_ALLOW_LOOPBACK_PLAINTEXT,
  operatorSwitchOn,
} from "../../src/env-switches";
import { DatabaseConfigError } from "../../src/failures";
import { declaredEnv } from "../helpers/connection";

const SWITCHES = [KUBERNETES_ALLOW_INSECURE_TLS, KUBERNETES_ALLOW_LOOPBACK_PLAINTEXT] as const;

afterEach(() => {
  for (const name of SWITCHES) delete process.env[name];
});

describe("the operator switches", () => {
  test("both are named as the manifest's runtime.env and the launchers name them, and read through that declaration", () => {
    expect(SWITCHES).toEqual(["KUBERNETES_ALLOW_INSECURE_TLS", "KUBERNETES_ALLOW_LOOPBACK_PLAINTEXT"]);
    expect(manifest.runtime.env.map((variable) => variable.name)).toEqual([...SWITCHES]);
    // The SDK's reader refuses a name the manifest does not declare, so reading both proves both are declared.
    for (const name of SWITCHES) expect(operatorSwitchOn(declaredEnv(), name)).toBe(false);
    expect(() => declaredEnv().get("KUBERNETES_ALLOW_ANYTHING")).toThrow(UndeclaredEnvironmentError);
  });

  test("off when unset, empty, false, off or 0, on for true, on or 1, trimmed and in any case", () => {
    for (const name of SWITCHES) {
      for (const value of [undefined, "", "  ", "false", "FALSE", "off", " Off ", "0"])
        expect(operatorSwitchOn(declaredEnv({ [name]: value }), name)).toBe(false);
      for (const value of ["true", "TRUE", " True ", "on", "ON", "1", " 1\t"])
        expect(operatorSwitchOn(declaredEnv({ [name]: value }), name)).toBe(true);
    }
  });

  test("any other value is refused naming the variable, as a configuration refusal", () => {
    for (const name of SWITCHES) {
      for (const value of ["yes", "no", "maybe", "2", "enabled", "t"]) {
        let thrown: unknown;
        try {
          operatorSwitchOn(declaredEnv({ [name]: value }), name);
        } catch (error) {
          thrown = error;
        }
        expect(thrown).toBeInstanceOf(DatabaseConfigError);
        expect((thrown as DatabaseConfigError).kind).toBe("config");
        expect((thrown as Error).message).toBe(`Invalid ${name}: expected true or false.`);
      }
    }
  });

  test("each read asks the open's declared environment anew and never the process's environment", () => {
    for (const name of SWITCHES) {
      // The process's environment turns the switch on; the open's declared environment leaves it unset, so it is off.
      process.env[name] = "true";
      expect(operatorSwitchOn(declaredEnv(), name)).toBe(false);
      // One reader whose value changes between reads: each read sees the value at that read, nothing is kept.
      const values: Record<string, string | undefined> = { [name]: "true" };
      const env = declaredEnv(values);
      expect(operatorSwitchOn(env, name)).toBe(true);
      values[name] = "false";
      expect(operatorSwitchOn(env, name)).toBe(false);
      values[name] = "1";
      expect(operatorSwitchOn(env, name)).toBe(true);
    }
  });
});
