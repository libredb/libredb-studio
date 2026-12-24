/** The token label Studio writes itself. It imports nothing, so the page and the server share it. */

const CHARACTERS = "abcdefghijklmnopqrstuvwxyz0123456789";

/** A new label, such as `studio-2026-12-24-k7qf`: the day in UTC and four random characters. */
export function newMcpTokenLabel(now: Date = new Date()): string {
  // Not randomUUID, which a browser offers only to a page over HTTPS or on localhost.
  const random = Array.from(crypto.getRandomValues(new Uint8Array(4)), (byte) => CHARACTERS[byte % CHARACTERS.length]);
  return `studio-${now.toISOString().slice(0, 10)}-${random.join("")}`;
}
