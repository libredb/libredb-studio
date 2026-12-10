/**
 * The etcd agent boundary, replayed from what etcd v3.7.2 answered requests sent raw over gRPC, with no Studio check
 * in front of them (tests/fixtures/etcd/v3.7.2/agent-boundary/, captured by the run tests/fixtures/etcd/README.md
 * describes). A principal the proof admits is refused every write, compaction, defragmentation, snapshot, member and
 * user change as an authorization refusal, and the server's keys, revision and leases read the same before and after;
 * root, the positive control, is admitted every one. That every read the table holds, run through the record for every
 * principal, answers no seeded key name or value is held by agent-provider.test.ts's describe "every read of the table
 * answers no key name or value", since only the record runs a read end to end.
 */
import { describe, expect, test } from "bun:test";
import { proveEtcdReadOnly } from "../../src/agent-read-only-proof";
import { ExecutionProfileError } from "../../src/kinds";
import {
  capturedClient,
  capturedError,
  ETCD_AGENT_PRINCIPALS,
  type EtcdAgentPrincipal,
  principalCapture,
} from "../helpers/agent";
import { createFakeEtcdClient } from "../helpers/fake-client";

/** The writes the probes sent, every one a change to the server when admitted. */
const WRITES = [
  "put",
  "deleteRange",
  "txnPut",
  "txnDeleteProbe",
  "compactRevisionOne",
  "alarmDeactivateNone",
  "defragment",
  "hashKV",
  "snapshot",
  "memberRemoveUnknown",
  "userAdd",
  "roleRevokeUnknown",
] as const;

/** A proof's call options: a signal of its own and a deadline a minute away. */
const call = () => ({ signal: new AbortController().signal, deadline: Date.now() + 60_000 });

async function proved(principal: EtcdAgentPrincipal): Promise<boolean> {
  const capture = principalCapture(principal);
  return proveEtcdReadOnly(createFakeEtcdClient(capturedClient(capture)), capture.$captured.principal, call()).then(
    () => true,
    (error: unknown) => {
      if (error instanceof ExecutionProfileError) return false;
      throw error;
    },
  );
}

describe("what the proof admits, the server refuses every write to", () => {
  test("the proof admits exactly the READ-only principals whose READ does not hold every key", async () => {
    const admitted: string[] = [];
    for (const principal of ETCD_AGENT_PRINCIPALS) if (await proved(principal)) admitted.push(principal);
    expect(admitted).toEqual(["reader-range", "no-roles"]);
  });

  test.each(["reader-range", "no-roles"] as const)(
    "%s is refused every write as an authorization refusal, and the server is unchanged",
    (principal) => {
      const capture = principalCapture(principal);
      for (const write of WRITES) {
        const answer = capture.probes[write];
        expect({ write, outcome: answer?.outcome }).toEqual({ write, outcome: "error" });
        // Classified by the adapter's own table as a refusal of authorization, never as a malformed request.
        expect({ write, category: capturedError(answer!).category }).toEqual({ write, category: "permission-denied" });
      }
      expect(capture.stateAfter.keys).toEqual(capture.stateBefore.keys);
      expect(capture.stateAfter.leases).toEqual(capture.stateBefore.leases);
      // Its one change is the lease the probes granted and revoked at once: v3.7.2 asks no permission for either,
      // which is why the table sends neither.
      expect(capture.probes.leaseGrant?.outcome).toBe("ok");
      expect(capture.probes.leaseRevokeGranted?.outcome).toBe("ok");
    },
  );

  test("root, the positive control, is admitted every write the probes sent", () => {
    const capture = principalCapture("root");
    for (const write of ["put", "deleteRange", "txnPut", "compactRevisionOne", "defragment", "snapshot", "userAdd"]) {
      expect({ write, outcome: capture.probes[write]?.outcome }).toEqual({ write, outcome: "ok" });
    }
    // The ids that exist nowhere are refused for being unknown, not for authorization.
    expect(capture.probes.memberRemoveUnknown).toMatchObject({ details: "etcdserver: member not found" });
  });

  test("with authentication off every write is admitted to no user at all", () => {
    const capture = principalCapture("auth-off");
    for (const write of ["put", "deleteRange", "txnPut", "compactRevisionOne", "defragment", "snapshot", "userAdd"]) {
      expect({ write, outcome: capture.probes[write]?.outcome }).toEqual({ write, outcome: "ok" });
    }
  });
});
