/**
 * A snapshot with its objects packed, as a run's record and the process hold keep it.
 *
 * Every step of a run reads the run's record again and parses it whole, and the objects of 5,000 tables of 60 columns
 * are over 30 MB as JSON. Packed they are one text of about 2 MB, which a read of the record passes over.
 *
 * Both directions go through the zlib stream, whose work is done off the main thread, and about a hundred objects at a
 * time: the server goes on answering others between two slices, and no text of the whole schema is ever in memory.
 */
import { pipeline } from "node:stream/promises";
import { createDeflateRaw, createInflateRaw } from "node:zlib";
import { assertPersistableState } from "./state-guard";
import type { AgentContextSnapshot, AgentInventoryObject, AgentPackedSnapshot } from "./types";

/** How many objects are written at a time. */
const SLICE = 100;

/**
 * The lines of the objects, a slice at a time.
 *
 * The record's own guard sees one text and cannot look into it, so each object passes the guard here, before it is
 * written.
 */
function* linesOf(objects: readonly AgentInventoryObject[]): Generator<Buffer> {
  for (let at = 0; at < objects.length; at += SLICE) {
    const slice = objects.slice(at, at + SLICE);
    slice.forEach((object, index) => assertPersistableState(object, `snapshot.objects[${at + index}]`));
    yield Buffer.from(slice.map((object) => `${JSON.stringify(object)}\n`).join(""));
  }
}

/** @throws {AgentStateError} When an object holds what a run's record may not. */
export async function packSnapshot(snapshot: AgentContextSnapshot): Promise<AgentPackedSnapshot> {
  const { objects } = snapshot;
  const parts: Buffer[] = [];
  // The fastest level: names and types repeat so much that a higher one saves little more.
  await pipeline(linesOf(objects), createDeflateRaw({ level: 1 }), async (deflated: AsyncIterable<Buffer>) => {
    for await (const part of deflated) parts.push(part);
  });
  return { ...snapshot, objects: { count: objects.length, deflated: Buffer.concat(parts).toString("base64") } };
}

/** @throws When the text is damaged: it does not inflate, a line of it is no JSON, or it holds another count. */
export async function unpackSnapshot(snapshot: AgentPackedSnapshot): Promise<AgentContextSnapshot> {
  const { objects: packed } = snapshot;
  const objects: AgentInventoryObject[] = [];
  const decoder = new TextDecoder();
  let rest = "";
  await pipeline([Buffer.from(packed.deflated, "base64")], createInflateRaw(), async (lines: AsyncIterable<Buffer>) => {
    for await (const part of lines) {
      const whole = (rest + decoder.decode(part, { stream: true })).split("\n");
      rest = whole.pop()!;
      for (const line of whole) objects.push(JSON.parse(line) as AgentInventoryObject);
    }
  });
  if (rest !== "" || objects.length !== packed.count) {
    throw new Error(`the packed schema holds ${objects.length} whole objects and names ${packed.count}`);
  }
  return { ...snapshot, objects };
}
