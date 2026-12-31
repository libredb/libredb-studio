/**
 * One of the two processes of the SQLite settings tests that save on one file at once: it reads the newest version and
 * saves on it, again and again, until the store has reached the version it was given.
 *
 *   bun settings-save-loop.ts <database file> <version to reach>
 *
 * It prints "ready" once the store is open and starts when its standard input ends, so that both start together. The
 * last line it prints is a `SaveLoopReport`.
 */
import { SQLiteStorageProvider } from "@/lib/storage/providers/sqlite";
import { SettingsConflict } from "@/lib/storage/types";

export interface SaveLoopReport {
  saved: number;
  /** What refused a save, by the error's code or name, except for a `SettingsConflict`, which is an expected answer. */
  unexpected: Record<string, number>;
}

async function main(file: string, last: number): Promise<void> {
  const provider = new SQLiteStorageProvider(file);
  await provider.initialize();
  console.log("ready");
  await Bun.stdin.text();
  const report: SaveLoopReport = { saved: 0, unexpected: {} };
  /* oxlint-disable no-await-in-loop -- each save stands on the version read before it. */
  for (;;) {
    const base = (await provider.readNewestSettings()).newest?.version ?? 0;
    if (base >= last) break;
    try {
      await provider.saveSettings({ base, document: "d", signature: "s", seal: { A_NAME: `${base}` }, remove: [] });
      report.saved++;
    } catch (error) {
      if (error instanceof SettingsConflict) continue;
      const { code, name } = error as Error & { code?: string };
      report.unexpected[code ?? name] = (report.unexpected[code ?? name] ?? 0) + 1;
    }
  }
  /* oxlint-enable no-await-in-loop */
  await provider.close();
  console.log(JSON.stringify(report));
}

if (import.meta.main) await main(process.argv[2], Number(process.argv[3]));
