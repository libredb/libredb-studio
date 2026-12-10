/**
 * A reader handed to the record's opener seam as an open answers it: the reader, over a session that has not ended,
 * for the tests whose reader is a fake and whose claim is not about a session ending.
 */
import type { OpenedReader } from "../../src/device-link";
import type { DeviceReader } from "../../src/provider";

export function openedReader(reader: DeviceReader): OpenedReader {
  return { reader, ended: () => false };
}
