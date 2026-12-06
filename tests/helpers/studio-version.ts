/**
 * Runs a test step under a Studio build that reports a version, or none.
 *
 * `getAppVersion()` (src/lib/app-version.ts) reads `NEXT_PUBLIC_APP_VERSION` on each call, and next.config.ts is its
 * only injector, so under bun the variable is unset unless a test sets it. `withStudioVersion` sets it to `version`,
 * or deletes it for `undefined`, runs `step`, and puts back what the process held before, whether `step` answers or
 * throws.
 */
export async function withStudioVersion<T>(version: string | undefined, step: () => T | Promise<T>): Promise<T> {
  const saved = process.env.NEXT_PUBLIC_APP_VERSION;
  if (version === undefined) delete process.env.NEXT_PUBLIC_APP_VERSION;
  else process.env.NEXT_PUBLIC_APP_VERSION = version;
  try {
    return await step();
  } finally {
    if (saved === undefined) delete process.env.NEXT_PUBLIC_APP_VERSION;
    else process.env.NEXT_PUBLIC_APP_VERSION = saved;
  }
}
