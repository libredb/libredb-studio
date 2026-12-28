/**
 * A process that has a LibreDB store file open, for the tests of what another process gets meanwhile and of what each way
 * to end leaves behind.
 *
 *   bun store-holder.ts <store file>
 *
 * It prints "ready" once the file is open. When its standard input ends it exits as a server does that stops, without
 * closing the file itself.
 */
import { acquireStore } from "@/lib/storage/open-store";

async function main(file: string): Promise<void> {
  acquireStore(file);
  console.log("ready");
  await Bun.stdin.text();
  process.exit(0);
}

if (import.meta.main) await main(process.argv[2]);
