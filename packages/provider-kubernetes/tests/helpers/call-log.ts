/**
 * A copy of Studio's tests/helpers/call-log.ts, as the Qdrant package keeps one.
 *
 * `expectCalls`, the assertion a client test makes about the requests the client put on the wire: a refused request
 * leaves the log empty, and an admitted one holds exactly its request lines, in order.
 *
 * A log is the array a fake client records into, or an object carrying that array as `calls`, the shape Studio's
 * shared copy of this helper took from its etcd fake client. An expected entry names a method, or a method and its
 * arguments, which are then compared deeply; a call recorded without arguments compares as an empty argument list.
 */
import { expect } from "bun:test";

export interface LoggedCall {
  readonly method: string;
  readonly args?: readonly unknown[];
}

export type CallLog = readonly LoggedCall[] | { readonly calls: readonly LoggedCall[] };

export type ExpectedCall = string | { readonly method: string; readonly args: readonly unknown[] };

export function expectCalls(log: CallLog, expected: readonly ExpectedCall[]): void {
  const calls: readonly LoggedCall[] = "calls" in log ? log.calls : log;
  const actual = calls.map((call, index) =>
    typeof expected[index] === "object" ? { method: call.method, args: call.args ?? [] } : call.method,
  );
  expect(actual).toEqual([...expected]);
}
