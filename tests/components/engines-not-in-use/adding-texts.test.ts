/** Each text the connection dialog says of adding an engine, for none, one and many (adding-texts.ts). */
import { describe, expect, test } from "bun:test";
import {
  asksText,
  notAddableText,
  runningText,
  unusedCountText,
  waitsText,
} from "@/components/engines-not-in-use/adding-texts";
import { engineRow, enginesAnswer, savedVersion, unusedRow } from "../../helpers/engines-page-ui";

const ANSWER = enginesAnswer([engineRow("redis", { saved: true }), unusedRow("kafka", { saved: false })], {
  ...savedVersion(3),
});
const connection = (name: string, owner: string | null = "ann@example.com") => ({ name, owner });

test("the row counts one engine and many", () => {
  expect(unusedCountText(1)).toBe("1 engine not in use");
  expect(unusedCountText(90)).toBe("90 engines not in use");
});

test("what waits for the restart, one engine and a pair, and what is in use by now", () => {
  expect(waitsText(["Apache Kafka"])).toBe("Restart Studio to use Apache Kafka.");
  expect(waitsText(["Presto", "Trino"])).toBe("Restart Studio to use Presto and Trino.");
  expect(runningText("Apache Kafka")).toBe("Apache Kafka is in use now. Load this page again to use it.");
});

describe("asksText", () => {
  test("names up to three connections with their owners, and says nothing of them where there is none", () => {
    const goes = ["Hive"];
    expect(asksText({ goes, connections: [] }, ANSWER)).toBe("The next restart also takes Hive out of use.");
    expect(asksText({ goes, connections: [connection("Warehouse")] }, ANSWER)).toBe(
      "The next restart also takes Hive out of use. 1 connection stops: Warehouse (ann@example.com).",
    );
    expect(
      asksText(
        {
          goes: ["Hive", "Impala"],
          connections: [connection("A"), connection("B", "bob@example.com"), connection("C", null)],
        },
        ANSWER,
      ),
    ).toBe(
      "The next restart also takes Hive and Impala out of use. 3 connections stop: A (ann@example.com), B (bob@example.com), C (set up by the operator).",
    );
  });

  test("counts four, and many engines", () => {
    const goes = ["A", "B", "C", "D", "E", "F", "G"];
    expect(asksText({ goes, connections: ["1", "2", "3", "4"].map((name) => connection(name)) }, ANSWER)).toBe(
      "The next restart also takes A, B, C, D, E and 2 more out of use. 4 connections stop.",
    );
  });

  test("says whose connections could not be read", () => {
    const unread = enginesAnswer([], {
      connections: {
        stored: [],
        unreadable: ["bob@example.com"],
        seeded: [],
        unreadableSources: ["seeds", "caprover-discovery"],
      },
    });
    expect(asksText({ goes: ["Hive"], connections: [] }, unread)).toBe(
      "The next restart also takes Hive out of use. The connections of bob@example.com could not be read. The operator's connections could not be read. The connections found by CapRover discovery could not be read.",
    );
  });
});

describe("notAddableText", () => {
  test("says what decides the engines, in the words of the dialog", () => {
    expect(notAddableText({ writable: false, reason: "variable", savesWithout: true }, ANSWER)).toBe(
      "LIBREDB_ENABLED_PROVIDERS decides which engines are in use. Change it in the environment of the server and restart Studio.",
    );
    expect(notAddableText({ writable: false, reason: "choice-unreadable" }, ANSWER)).toBe(
      "Version 3 of the choice cannot be read, so no engine can be added here. An earlier version can be brought back under Admin, Engines.",
    );
    expect(notAddableText({ writable: false, reason: "governance" }, ANSWER)).toStartWith(
      "Every engine is in use, because GOVERNANCE_SOURCE is set",
    );
  });
});
