/**
 * The redaction of every response, ported from Studio's legacy redaction test with its titles. Every value a Secret
 * carries here is generated at run time, where the legacy test wrote base64 and plain literals.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  LAST_APPLIED_ANNOTATION,
  MACHINE_REDACTED,
  MAX_RESPONSE_NESTING,
  readsSecrets,
  redactResponse,
  REMOVED_ANNOTATION_VALUE,
  SECRET_ANNOTATION_MAX_CHARS,
} from "../../src/redaction";
import { markerSecret, secretMarker } from "../helpers/marked-secret";

const SECRETS = { group: "", resource: "secrets" };
const CONFIGMAPS = { group: "", resource: "configmaps" };
/** A Secret's data value as the server answers it, base64, and a stringData value, plain; both generated. */
const value = Buffer.from(`marker-${randomUUID()}`, "utf8").toString("base64");
const plain = `marker-${randomUUID()}`;
const applied = JSON.stringify({ data: { password: value } });

/** A Secret as the server answers it, optionally without its kind (a typed list's items carry none). */
function secret(withKind = true): Record<string, unknown> {
  return {
    ...(withKind ? { kind: "Secret", apiVersion: "v1" } : {}),
    metadata: {
      name: "db",
      namespace: "shop",
      annotations: { [LAST_APPLIED_ANNOTATION]: applied, team: "shop" },
      managedFields: [{ manager: "kubectl" }],
    },
    type: "Opaque",
    data: { password: value },
    stringData: { password: plain },
  };
}

function assertClean(body: unknown): void {
  const text = JSON.stringify(body);
  expect(text).not.toContain(value);
  expect(text).not.toContain(plain);
  expect(text).not.toContain(LAST_APPLIED_ANNOTATION);
  expect(text).not.toContain("managedFields");
}

describe("redactResponse on a request for secrets", () => {
  test("a Secret alone loses data, stringData, the last-applied annotation and managedFields, and keeps the rest", () => {
    const body = redactResponse(SECRETS, secret());
    assertClean(body);
    expect(body).toEqual({
      kind: "Secret",
      apiVersion: "v1",
      metadata: { name: "db", namespace: "shop", annotations: { team: "shop" } },
      type: "Opaque",
    });
  });

  test("in a typed list whose items carry no kind", () => {
    assertClean(redactResponse(SECRETS, { kind: "SecretList", items: [secret(false), secret(false)] }));
  });

  test("in a Table row, and in a one-row Table for describe", () => {
    assertClean(
      redactResponse(SECRETS, {
        kind: "Table",
        rows: [
          { cells: ["db", "Opaque", 1, "5m"], object: { kind: "PartialObjectMetadata", ...secret(false) } },
          "not a row",
        ],
      }),
    );
    assertClean(redactResponse(SECRETS, { kind: "Table", rows: [{ cells: ["db"], object: secret(false) }] }));
  });

  test("in a watch event, a Table inside a watch event, and a document of an -o yaml list", () => {
    assertClean(redactResponse(SECRETS, { type: "MODIFIED", object: secret(false) }));
    assertClean(
      redactResponse(SECRETS, { type: "ADDED", object: { kind: "Table", rows: [{ object: secret(false) }] } }),
    );
    assertClean(redactResponse(SECRETS, { kind: "List", items: [secret()] }));
  });

  test("a Secret without metadata or annotations is still redacted", () => {
    expect(redactResponse<unknown>(SECRETS, { data: { a: value } })).toEqual({});
    expect(redactResponse<unknown>(SECRETS, { metadata: { name: "x" }, data: { a: value } })).toEqual({
      metadata: { name: "x" },
    });
  });
});

describe("a Secret's other annotations", () => {
  test("a tool's copy of the applied Secret under its own annotation is removed, short plain values are kept", () => {
    const body = redactResponse<unknown>(SECRETS, {
      kind: "Secret",
      metadata: {
        name: "db",
        annotations: {
          "kapp.k14s.io/original": applied,
          "example.com/applied": `data:\n  password: ${value}\n`,
          "example.com/long": "x".repeat(SECRET_ANNOTATION_MAX_CHARS + 1),
          "example.com/edge": "y".repeat(SECRET_ANNOTATION_MAX_CHARS),
          "kubernetes.io/service-account.name": "default",
        },
      },
      data: { password: value },
    });
    assertClean(body);
    expect(body).toEqual({
      kind: "Secret",
      metadata: {
        name: "db",
        annotations: {
          "kapp.k14s.io/original": REMOVED_ANNOTATION_VALUE,
          "example.com/applied": REMOVED_ANNOTATION_VALUE,
          "example.com/long": REMOVED_ANNOTATION_VALUE,
          "example.com/edge": "y".repeat(SECRET_ANNOTATION_MAX_CHARS),
          "kubernetes.io/service-account.name": "default",
        },
      },
    });
  });

  test("a non-text annotation value of a Secret is removed as well", () => {
    expect(
      redactResponse<unknown>(SECRETS, { metadata: { annotations: { "example.com/odd": { data: value } } } }),
    ).toEqual({ metadata: { annotations: { "example.com/odd": REMOVED_ANNOTATION_VALUE } } });
  });

  test("a ConfigMap's long annotation is not touched", () => {
    const long = "z".repeat(SECRET_ANNOTATION_MAX_CHARS + 10);
    expect(
      redactResponse<unknown>(CONFIGMAPS, { kind: "ConfigMap", metadata: { annotations: { "example.com/a": long } } }),
    ).toEqual({ kind: "ConfigMap", metadata: { annotations: { "example.com/a": long } } });
  });
});

describe("a response nested deeper than Studio reads", () => {
  const NESTED =
    "The API server answered with objects nested deeper than any Kubernetes response, so Studio shows nothing of it.";

  function nested(depth: number, wrap: (inner: unknown) => unknown): unknown {
    let body: unknown = secret();
    for (let level = 0; level < depth; level += 1) body = wrap(body);
    return body;
  }

  test("20,000 levels of items, rows or watch events answer a sentence, not a stack overflow", () => {
    for (const wrap of [
      (inner: unknown) => ({ items: [inner] }),
      (inner: unknown) => ({ rows: [{ object: inner }] }),
      (inner: unknown) => ({ type: "ADDED", object: inner }),
    ]) {
      expect(() => redactResponse(SECRETS, nested(20_000, wrap))).toThrow(NESTED);
    }
  });

  test("nesting up to the cap is redacted; one level past it is refused", () => {
    const wrap = (inner: unknown) => ({ items: [inner] });
    assertClean(redactResponse(SECRETS, nested(MAX_RESPONSE_NESTING, wrap)));
    expect(() => redactResponse(SECRETS, nested(MAX_RESPONSE_NESTING + 1, wrap))).toThrow(NESTED);
  });
});

describe("redactResponse on any other request", () => {
  test("an object whose kind is Secret is redacted wherever it arrives", () => {
    assertClean(redactResponse({ group: "", resource: "events" }, { kind: "List", items: [secret()] }));
  });

  test("a ConfigMap keeps its data and loses only managedFields and nothing else", () => {
    const configMap = {
      kind: "ConfigMap",
      metadata: { name: "app", annotations: { [LAST_APPLIED_ANNOTATION]: "{}" }, managedFields: [{}] },
      data: { mode: "dark" },
    };
    expect(redactResponse<unknown>(CONFIGMAPS, configMap)).toEqual({
      kind: "ConfigMap",
      metadata: { name: "app", annotations: { [LAST_APPLIED_ANNOTATION]: "{}" } },
      data: { mode: "dark" },
    });
  });

  test("a body that is not an object passes untouched", () => {
    expect(redactResponse(SECRETS, "text")).toBe("text");
    expect(redactResponse(SECRETS, null)).toBeNull();
  });

  test("readsSecrets is the core group's secrets alone", () => {
    expect(readsSecrets(SECRETS)).toBe(true);
    expect(readsSecrets({ group: "external-secrets.io", resource: "secrets" })).toBe(false);
    expect(readsSecrets(CONFIGMAPS)).toBe(false);
  });
});

describe("the machine branch", () => {
  test("keeps a Secret's data, stringData and annotation keys and masks every value", () => {
    const body = markerSecret();
    redactResponse({ group: "", resource: "secrets" }, body, "machine");
    const text = JSON.stringify(body);
    expect(text).not.toContain(secretMarker);
    const masked = MACHINE_REDACTED;
    expect(body.data).toEqual({ password: masked });
    expect(body.stringData).toEqual({ token: masked });
    const annotations = (body.metadata as { annotations: Record<string, string> }).annotations;
    expect(annotations[LAST_APPLIED_ANNOTATION]).toBe(MACHINE_REDACTED);
    expect(annotations.team).toBe(MACHINE_REDACTED);
    expect(text).not.toContain(REMOVED_ANNOTATION_VALUE);
  });

  test("the editor branch is unchanged: data deleted, last-applied deleted, the Studio marker", () => {
    const body = markerSecret();
    redactResponse({ group: "", resource: "secrets" }, body);
    expect("data" in body).toBe(false);
    expect(JSON.stringify(body)).not.toContain(MACHINE_REDACTED);
  });

  test("a Secret without data, stringData or annotations gains none of them", () => {
    const body = redactResponse<unknown>(SECRETS, { kind: "Secret", metadata: { name: "db" } }, "machine");
    expect(body).toEqual({ kind: "Secret", metadata: { name: "db" } });
    expect(redactResponse<unknown>(SECRETS, { data: { a: value } }, "machine")).toEqual({
      data: { a: MACHINE_REDACTED },
    });
  });

  test("a data, stringData or annotations value that is not a map is removed, never passed through", () => {
    const body = redactResponse<unknown>(
      SECRETS,
      { kind: "Secret", metadata: { name: "db", annotations: value }, data: value, stringData: [value] },
      "machine",
    );
    expect(body).toEqual({ kind: "Secret", metadata: { name: "db" } });
  });

  test("a ConfigMap on the machine branch keeps its data and annotations as they are", () => {
    const configMap = {
      kind: "ConfigMap",
      metadata: { name: "app", annotations: { team: "shop" }, managedFields: [{}] },
      data: { mode: "dark" },
    };
    expect(redactResponse<unknown>(CONFIGMAPS, configMap, "machine")).toEqual({
      kind: "ConfigMap",
      metadata: { name: "app", annotations: { team: "shop" } },
      data: { mode: "dark" },
    });
  });
});
