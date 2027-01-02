import { describe, expect, test } from "bun:test";
import type { EngineNotInUse } from "@/lib/catalog/client-catalog";
import { unusedPasteSentence, unusedSearchSentence } from "@/lib/catalog/engines-not-in-use";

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

  test("answers null where it finds none, and where every engine is in use", () => {
    expect(unusedSearchSentence([KAFKA, SNOWFLAKE], "zzz")).toBeNull();
    expect(unusedSearchSentence([], "kafka")).toBeNull();
  });
});

describe("unusedPasteSentence", () => {
  const unused = [ACME, ACME_JDBC, KAFKA, SNOWFLAKE];
  const named = (name: string) =>
    `This address is for ${name}, which is on this server and not in use. An administrator can add it.`;

  test("names the engine whose address the text starts as, whatever the case of its scheme", () => {
    expect(unusedPasteSentence(unused, "snowflake://acct/db")).toBe(named("Snowflake"));
    expect(unusedPasteSentence(unused, "  SNOWFLAKE://a")).toBe(named("Snowflake"));
  });

  test("the longest prefix decides between two engines", () => {
    expect(unusedPasteSentence([engine("j", "Any Java", [], ["jdbc:"]), ACME_JDBC], "jdbc:acme://h/db")).toBe(
      named("Acme Java"),
    );
    expect(unusedPasteSentence([engine("w", "Acme Wide", [], ["acmestore:"]), ACME], "AcmeStore://user:pass@h")).toBe(
      named("Acme Store"),
    );
  });

  test("never names an engine by http:// or https:// alone, nor by a bare host", () => {
    for (const text of ["HTTPS://x", "https://x.snowflakecomputing.com", "http://x", "x.snowflakecomputing.com"]) {
      expect({ text, sentence: unusedPasteSentence(unused, text) }).toEqual({ text, sentence: null });
    }
  });

  test("answers null where every engine is in use", () => {
    expect(unusedPasteSentence([], "snowflake://a")).toBeNull();
  });
});
