/**
 * What memory the server has, for the boot banner: the limit of its container or cgroup, or the machine's memory
 * where there is none, and the heap V8 took from it (docs/MEMORY.md).
 */

import { totalmem } from "node:os";
import { getHeapStatistics } from "node:v8";
import { REPO_URL } from "@/lib/community/repo";

const MIB = 1024 ** 2;

export interface ServerMemory {
  /** `process.constrainedMemory()`: the limit, or without one 0, the machine's memory or a number past it. */
  constrainedBytes: number;
  machineBytes: number;
  /** V8's heap limit; undefined on Bun, which reports the heap it has under that name and has no such limit. */
  heapLimitBytes: number | undefined;
}

export function readServerMemory(): ServerMemory {
  return {
    constrainedBytes: process.constrainedMemory(),
    machineBytes: totalmem(),
    heapLimitBytes: process.versions.bun === undefined ? getHeapStatistics().heap_size_limit : undefined,
  };
}

/** Whole MiB under 1 GiB, and GiB with one digit after the point at the most from there on. */
function formatMemory(bytes: number): string {
  const mib = Math.round(bytes / MIB);
  return mib < 1024 ? `${mib} MiB` : `${Math.round((mib / 1024) * 10) / 10} GiB`;
}

export function memoryLines({ constrainedBytes, machineBytes, heapLimitBytes }: ServerMemory): string[] {
  const heap = heapLimitBytes === undefined ? "" : `, heap up to ${formatMemory(heapLimitBytes)}`;
  if (constrainedBytes > 0 && constrainedBytes < machineBytes) {
    return [`Memory  ->  ${formatMemory(constrainedBytes)}${heap}`];
  }
  return [
    `Memory  ->  no limit set, the machine has ${formatMemory(machineBytes)}${heap}`,
    `A server that many people use should have a limit: ${REPO_URL}/blob/main/docs/MEMORY.md`,
  ];
}
