/**
 * An object edit apply that never answers, with real timers, in a bounded Node child (src/lib/api/object-edit-session.ts):
 * the apply's deadline, the statement timeout plus the slack, is set 50 ms out through the facade's clock, so the child
 * answers within its spawn timeout. Without the host's wait the child waits until the spawn timeout kills it, and the
 * case fails within seconds; the child holds a referenced interval, so Node cannot exit early on the unsettled apply
 * (tests/helpers/bounded-node-child.ts).
 *
 * The caller's signal is aborted before the apply starts, and the apply still waits until its deadline: its wait ends
 * there alone. tests/api/db/objects/edit-package-engine.test.ts holds the same rule through the route, with the real
 * deadline of a connection's statement timeout.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import path from "node:path";
import type { EXECUTE_SLACK_MS } from "@/lib/api/editor-query";
import type { packageEdit } from "@/lib/api/object-edit-session";
import type { errorKind, errorOutcome } from "@/lib/db/error-record";
import type { createHostCore } from "@/lib/provider-host/core/host-core";
import type { installHostCore } from "@/lib/provider-host/instance";
import { boundedChild } from "../../../helpers/bounded-node-child";

interface ChildDeps {
  readonly EXECUTE_SLACK_MS: typeof EXECUTE_SLACK_MS;
  readonly packageEdit: typeof packageEdit;
  readonly errorKind: typeof errorKind;
  readonly errorOutcome: typeof errorOutcome;
  readonly createHostCore: typeof createHostCore;
  readonly installHostCore: typeof installHostCore;
}

const SOURCE = path.join(import.meta.dir, "..", "..", "..", "..", "src");

const child = boundedChild({
  label: "object-edit-session-bounds",
  imports: [
    { from: path.join(SOURCE, "lib", "api", "editor-query.ts"), names: ["EXECUTE_SLACK_MS"] },
    { from: path.join(SOURCE, "lib", "api", "object-edit-session.ts"), names: ["packageEdit"] },
    { from: path.join(SOURCE, "lib", "db", "error-record.ts"), names: ["errorKind", "errorOutcome"] },
    { from: path.join(SOURCE, "lib", "provider-host", "core", "host-core.ts"), names: ["createHostCore"] },
    { from: path.join(SOURCE, "lib", "provider-host", "instance.ts"), names: ["installHostCore"] },
  ],
  runCase: async (deps: ChildDeps) => {
    deps.installHostCore(deps.createHostCore(), "test");
    const queryTimeout = 1_000;
    const entry = {
      id: "entry",
      role: "config",
      label: "entry",
      labelPlural: "entries",
      hasSource: true,
      sourceLanguage: "plaintext",
      hasColumns: false,
      acceptsSourceEdits: true,
      childKinds: [],
      attachedTo: null,
      acceptsRowWrites: false,
      enumeratedBy: null,
      countIsListing: false,
      machineNames: null,
      group: null,
    };
    // A session offering the object edit, whose apply never settles; no container level and one editable kind.
    const session = {
      calls: {
        console: {
          execute: { honours: [] },
          cancel: "not-offered",
          endScope: "not-offered",
          transaction: "not-offered",
        },
        objects: { tree: "not-offered", source: "offered", edit: "offered" },
        maintenance: { run: "not-offered", preview: "not-offered" },
        monitoring: { panel: "not-offered", poolStats: "not-offered" },
      },
      objectModel: {
        containerLevels: [],
        containerPathShapes: "exact",
        containerNameSpelling: null,
        objectKinds: [entry],
        rowActions: [],
        containersNameKinds: false,
        tablesNeedContainer: false,
        tablesAreDerivedGroupings: false,
        agentWalkScope: null,
        schemaDiffScope: null,
        maskedNameKinds: [],
      },
      edit: () => new Promise<never>(() => {}),
    };
    const ends: string[] = [];
    const target = {
      session,
      env: { get: () => undefined },
      timeout: () => queryTimeout,
      started: () => undefined,
      ended: (record: { kind: string }) => {
        ends.push(record.kind);
      },
    } as never;
    // The caller has already left; the apply does not wait on it.
    const caller = new AbortController();
    caller.abort(new Error("the reader left"));
    const edit = deps.packageEdit(
      target,
      caller.signal,
      "bounds",
      // The apply's deadline, the statement timeout plus the slack, ends 50 ms from now.
      () => Date.now() - queryTimeout - deps.EXECUTE_SLACK_MS + 50,
    );
    const text = "a";
    try {
      await edit.apply({
        planVersion: 1,
        planId: "p",
        issuedAt: new Date(0).toISOString(),
        connectionFingerprint: "f",
        type: "acme" as never,
        path: ["k"],
        kind: "entry",
        partId: "value",
        strategy: "replace-in-place-command",
        unit: {
          medium: "command",
          name: "PUT",
          arguments: [],
          payload: { text, language: "plaintext", segments: [{ from: "user", start: 0, end: text.length }] },
        },
        session: [],
        revision: { check: "unavailable", reason: "none" },
        consequences: [],
      });
      return "answered";
    } catch (error) {
      const name = (error as Error).name;
      return `${name} ${deps.errorKind(error)} ${deps.errorOutcome(error)} ${(error as Error).message} ended ${ends.join(",")}`;
    }
  },
  heapLimitMiB: 256,
  timeoutMs: 3_000,
});

beforeAll(async () => {
  await child.build();
});

afterAll(() => {
  child.remove();
});

describe("an object edit apply in a bounded child", () => {
  test("an apply that never answers is stopped at its deadline, not at the caller's signal, StudioTimeoutRefusal naming the apply", async () => {
    expect(await child.run<unknown>("never-answers")).toBe(
      "TimeoutError studio-timeout-refusal unknown The object edit apply did not answer within the statement timeout of 1 second and 10 seconds more for the engine's own answer, so Studio stopped waiting for it. ended stopped",
    );
  });
});
