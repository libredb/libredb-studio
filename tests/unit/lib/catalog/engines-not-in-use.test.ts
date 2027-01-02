import { describe, expect, test } from "bun:test";
import type { EngineNotInUse } from "@/lib/catalog/client-catalog";
import { unusedPaste, unusedSearchSentence } from "@/lib/catalog/engines-not-in-use";

/**
 * What the connection dialog says of an engine that is on the server and not in use, when a search or a pasted address
 * finds one and no engine in use (src/lib/catalog/engines-not-in-use.ts). The engines are this file's own, so the
 * sentences are held whatever the bundled packages declare.
 */

const engine = (
  id: string,
  name: string,
  products: readonly string[] = [],
  pastePrefixes: readonly string[] = [],
): EngineNotInUse => ({ id, name, products, pastePrefixes });

const KAFKA = engine("kafka", "Apache Kafka", ["Redpanda", "WarpStream"]);
const SNOWFLAKE = engine("snowflake", "Snowflake", [], ["snowflake://"]);
const ACME = engine("acme", "Acme Store", [], ["acme:", "acmestore://"]);
const ACME_JDBC = engine("acmejdbc", "Acme Java", [], ["jdbc:acme://", "jdbc:"]);
/** In the order the picker lists them, as the server sends them. */
const HIVE_TO_SPARK = [
  engine("hive", "Apache Hive"),
  engine("ignite", "Apache Ignite"),
  engine("impala", "Apache Impala"),
  engine("kudu", "Apache Kudu"),
  engine("spark", "Apache Spark"),
];

describe("unusedSearchSentence", () => {
  test("names one engine found by its name or by its id", () => {
    const sentence = "Apache Kafka is on this server and not in use. An administrator can add it.";
    expect(unusedSearchSentence([KAFKA, SNOWFLAKE], "Apache K")).toBe(sentence);
    expect(unusedSearchSentence([engine("mq", "Acme Queue"), SNOWFLAKE], "MQ")).toBe(
      "Acme Queue is on this server and not in use. An administrator can add it.",
    );
  });

  test("names the product and the engine that opens it, for one engine found by a product", () => {
    expect(unusedSearchSentence([KAFKA, SNOWFLAKE], "redpanda")).toBe(
      "Redpanda is opened with Apache Kafka, which is on this server and not in use. An administrator can add it.",
    );
  });

  test("lists two or three engines by name, and counts the ones after the third", () => {
    expect(unusedSearchSentence(HIVE_TO_SPARK.slice(0, 2), "apache")).toBe(
      "On this server and not in use: Apache Hive, Apache Ignite. An administrator can add them.",
    );
    expect(unusedSearchSentence(HIVE_TO_SPARK.slice(0, 3), "apache")).toBe(
      "On this server and not in use: Apache Hive, Apache Ignite, Apache Impala. An administrator can add them.",
    );
    expect(unusedSearchSentence(HIVE_TO_SPARK, "apache")).toBe(
      "On this server and not in use: Apache Hive, Apache Ignite, Apache Impala and 2 more. An administrator can add them.",
    );
  });

  test("sends nobody to an administrator where the person can add one", () => {
    expect(unusedSearchSentence([KAFKA, SNOWFLAKE], "kafka", true)).toBe(
      "Apache Kafka is on this server and not in use.",
    );
    expect(unusedSearchSentence([KAFKA, SNOWFLAKE], "redpanda", true)).toBe(
      "Redpanda is opened with Apache Kafka, which is on this server and not in use.",
    );
    expect(unusedSearchSentence(HIVE_TO_SPARK.slice(0, 2), "apache", true)).toBe(
      "On this server and not in use: Apache Hive, Apache Ignite.",
    );
    expect(unusedSearchSentence(HIVE_TO_SPARK, "apache", true)).toBe(
      "On this server and not in use: Apache Hive, Apache Ignite, Apache Impala and 2 more.",
    );
    expect(unusedSearchSentence([KAFKA], "zzz", true)).toBeNull();
  });

  test("answers null where it finds none, and where every engine is in use", () => {
    expect(unusedSearchSentence([KAFKA, SNOWFLAKE], "zzz")).toBeNull();
    expect(unusedSearchSentence([], "kafka")).toBeNull();
  });
});

describe("unusedPaste", () => {
  const unused = [ACME, ACME_JDBC, KAFKA, SNOWFLAKE];
  const named = (name: string) =>
    `This address is for ${name}, which is on this server and not in use. An administrator can add it.`;

  test("names the engine whose address the text starts as, whatever the case of its scheme", () => {
    expect(unusedPaste(unused, "snowflake://acct/db")?.sentence).toBe(named("Snowflake"));
    expect(unusedPaste(unused, "  SNOWFLAKE://a")?.sentence).toBe(named("Snowflake"));
  });

  test("the longest prefix decides between two engines", () => {
    expect(unusedPaste([engine("j", "Any Java", [], ["jdbc:"]), ACME_JDBC], "jdbc:acme://h/db")?.sentence).toBe(
      named("Acme Java"),
    );
    expect(unusedPaste([engine("w", "Acme Wide", [], ["acmestore:"]), ACME], "AcmeStore://user:pass@h")?.sentence).toBe(
      named("Acme Store"),
    );
  });

  test("says which engine it names, and sends nobody to an administrator where the person can add it", () => {
    expect(unusedPaste(unused, "acmestore://h", true)).toEqual({
      engine: "acme",
      sentence: "This address is for Acme Store, which is on this server and not in use.",
    });
    expect(unusedPaste(unused, "acmefoo://h", true)).toBeNull();
  });

  test("never names an engine by http:// or https:// alone, nor by a bare host", () => {
    for (const text of ["HTTPS://x", "https://x.snowflakecomputing.com", "http://x", "x.snowflakecomputing.com"]) {
      expect({ text, sentence: unusedPaste(unused, text)?.sentence ?? null }).toEqual({ text, sentence: null });
    }
  });

  test("answers null where every engine is in use", () => {
    expect(unusedPaste([], "snowflake://a")).toBeNull();
  });
});
